/**
 * Sync Engine – orchestrates Discord ↔ Foundry journal synchronization.
 * Extracted from initialize.js so that initialization logic and business
 * logic live in separate, testable modules.
 */

import { DiscordApiClient } from "./discord-api-client.js";
import { createOrUpdateJournalEntry } from "./journal-manager.js";
import { getDiscordSyncInstance } from "./module-state.js";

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
  }

  /**
   * Build and cache a DiscordApiClient instance using current settings.
   * Returns the cached client if one already exists.
   * @returns {DiscordApiClient}
   */
  _ensureApiClient() {
    if (this.apiClient) return this.apiClient;

    const token = game.settings.get("foundry-vtt-discord-sync", "discordToken");
    const apiUrl = game.settings.get("foundry-vtt-discord-sync", "discordApiUrl") || "https://discord.com/api/v10";

    this.apiClient = new DiscordApiClient(apiUrl, token);
    return this.apiClient;
  }

  /**
   * Manually trigger a sync with Discord.
   * @returns {Promise<void>}
   */
  async manualSync() {
    const apiClient = this._ensureApiClient();

    // Connect to Discord (simulated for now)
    const connected = await apiClient.connect();
    if (!connected) return;

    // Fetch posts from forum channel
    const guildId = game.settings.get("foundry-vtt-discord-sync", "guildId");
    const forumChannelId = game.settings.get("foundry-vtt-discord-sync", "forumChannelId");
    const posts = await apiClient.fetchForumPosts(guildId, forumChannelId);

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
  }

  /**
   * Start automatic synchronization at configured intervals.
   * Reads current settings from game.settings so it always uses the latest values.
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
        await this.manualSync();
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
