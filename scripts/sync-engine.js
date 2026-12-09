/**
 * Sync Engine – orchestrates Discord ↔ Foundry journal synchronization.
 */

import { DiscordApiClient } from "./discord-api-client.js";
import { ForumPostFetcher } from "./forum-post-fetcher.js";
import { createOrUpdateJournalEntry } from "./journal-manager.js";
import { updateLastSessionJournal } from "./last-session-journal.js";

const MODULE_ID = "foundry-vtt-discord-sync";

/**
 * Sanitize a numeric ID by stripping all non-numeric characters.
 * Returns the cleaned string (may be empty if input was invalid).
 * @param {*} id - Raw input value.
 * @returns {string} Sanitized numeric string.
 */
function sanitizeNumericId(id) {
  if (id == null) return "";
  return String(id).replace(/\D/g, "");
}

/**
 * Validate Discord configuration settings before a sync operation.
 * Returns a structured result with validity flag and descriptive error messages.
 * @returns {{ valid: boolean, errors: string[] }}
 */
function validateDiscordConfig() {
  const errors = [];

  const token = game.settings.get(MODULE_ID, "discordToken");
  if (!token || String(token).trim() === "") {
    errors.push("Discord Bot Token is not configured. Please check your module settings.");
  }

  const guildId = sanitizeNumericId(game.settings.get(MODULE_ID, "guildId"));
  if (!guildId) {
    errors.push("Guild ID is missing or invalid. It must be a numeric value.");
  }

  const forumChannelId = sanitizeNumericId(game.settings.get(MODULE_ID, "forumChannelId"));
  if (!forumChannelId) {
    errors.push("Forum Channel ID is missing or invalid. It must be a numeric value.");
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Manages the lifecycle of Discord-to-Foundry synchronization, including
 * automatic interval-based sync and manual triggers.
 */
export class DiscordSync {
  constructor() {
    /** @type {string} */
    this.name = "DiscordSync";
    /** @type {object} */
    this.settings = {};
    /** @type {number|null} */
    this.intervalId = null;
    /** @type {DiscordApiClient|null} */
    this.apiClient = null;
    /** @type {ForumPostFetcher|null} */
    this.forumPostFetcher = null;
  }

  /**
   * Build and cache a DiscordApiClient instance using current settings.
   * Returns the cached client if one already exists.
   * @returns {DiscordApiClient}
   */
  _ensureApiClient() {
    if (this.apiClient) return this.apiClient;

    const token = game.settings.get(MODULE_ID, "discordToken");
    const apiUrl = game.settings.get(MODULE_ID, "discordApiUrl") || "https://discord.com/api/v10";

    this.apiClient = new DiscordApiClient(apiUrl, token);
    return this.apiClient;
  }

  /**
   * Build and cache a ForumPostFetcher instance using the current API client.
   * Returns the cached fetcher if one already exists.
   * @returns {ForumPostFetcher}
   */
  _ensureForumPostFetcher() {
    if (this.forumPostFetcher) return this.forumPostFetcher;

    const apiClient = this._ensureApiClient();
    this.forumPostFetcher = new ForumPostFetcher(apiClient);
    return this.forumPostFetcher;
  }

  /**
   * Manually trigger a sync with Discord.
   * Validates configuration before attempting any API calls.
   * Fetches both active and archived forum posts (full history).
   * @returns {Promise<void>}
   */
  async manualSync() {
    const validation = validateDiscordConfig();
    if (!validation.valid) {
      for (const error of validation.errors) {
        ui.notifications.warn(error);
      }
      return;
    }

    const apiClient = this._ensureApiClient();

    const connected = await apiClient.connect();
    if (!connected) return;

    // Fetch ALL posts from forum channel (active + archived)
    const guildId = sanitizeNumericId(game.settings.get(MODULE_ID, "guildId"));
    const forumChannelId = sanitizeNumericId(game.settings.get(MODULE_ID, "forumChannelId"));
    const posts = await this._ensureForumPostFetcher().fetchForumPosts(guildId, forumChannelId, true);

    if (posts.length === 0) {
      ui.notifications.info("No new posts found.");
      return;
    }

    // Create/update journal entries for each post
    for (const post of posts) {
      try {
        await createOrUpdateJournalEntry(post);
      } catch (error) {
        console.error(`Error syncing post "${post.title}":`, error);
        continue; // Continue with other posts even if one fails
      }
    }

    // Update the "Last Session" journal entry with aggregated data.
    try {
      await updateLastSessionJournal(posts);
    } catch (error) {
      console.error('Error updating "Last Session" journal:', error);
      // Non-fatal — don't block sync if this fails.
    }
  }

  /**
   * Start automatic synchronization at configured intervals.
   * Reads current settings from game.settings so it always uses the latest values.
   * Auto-sync only fetches active (recent) threads, not archived ones.
   */
  async startAutoSync() {
    const enabled = game.settings.get("foundry-vtt-discord-sync", "autoSyncEnabled");
    const frequency = game.settings.get("foundry-vtt-discord-sync", "syncFrequency");

    if (!enabled) return;

    // Clear any existing interval
    this.stopAutoSync();

    // Set up new interval
    this.intervalId = setInterval(async () => {
      try {
        const validation = validateDiscordConfig();
        if (!validation.valid) {
          console.warn("Auto sync skipped — invalid config:", validation.errors);
          return;
        }

        const apiClient = this._ensureApiClient();
        await apiClient.connect();

        // Auto-sync: only active (recent) threads, no archived.
        const guildId = sanitizeNumericId(game.settings.get(MODULE_ID, "guildId"));
        const forumChannelId = sanitizeNumericId(game.settings.get(MODULE_ID, "forumChannelId"));
        const posts = await this._ensureForumPostFetcher().fetchForumPosts(guildId, forumChannelId, false);

        if (posts.length === 0) return;

        for (const post of posts) {
          try {
            await createOrUpdateJournalEntry(post);
          } catch (error) {
            console.error(`Error syncing post "${post.title}":`, error);
          }
        }

        // Update the "Last Session" journal entry with aggregated data.
        try {
          await updateLastSessionJournal(posts);
        } catch (error) {
          console.error('Error updating "Last Session" journal:', error);
        }
      } catch (error) {
        console.error("Auto sync failed:", error);
        ui.notifications.error("Automatic sync failed. Check logs for details.");
      }
    }, frequency * 60000); // Convert minutes to milliseconds

    console.log(`Auto-sync started with ${frequency} minute intervals`);
  }

  /**
   * Stop automatic synchronization.
   */
  stopAutoSync() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
      console.log("Auto-sync stopped");
    }
  }

  /**
   * Respond to settings changes by restarting auto-sync with new configuration.
   * Called internally when relevant settings change.
   */
  onSettingsChanged() {
    this.stopAutoSync();
    this.startAutoSync();
  }
}
