/**
 * Foundry VTT Discord Sync Module
 * Syncs posts from selected channels in Discord with journal entries in Foundry.
 */

import { DiscordApiClient } from "./discord-api-client.js";
import { createOrUpdateJournalEntry, hasRenderableContent } from "./journal-manager.js";

class DiscordSync {
  constructor() {
    this.name = "DiscordSync";
    this.settings = {};
    this.intervalId = null;
    this.apiClient = null; // DiscordApiClient instance, created after credentials are read
  }

  async init() {
    // Register the module settings
    game.settings.register("foundry-vtt-discord-sync", "discordToken", {
      name: "Discord Bot Token",
      hint: "Your Discord bot token for accessing the server.",
      scope: "world",
      config: true,
      type: String,
      default: ""
    });

    game.settings.register("foundry-vtt-discord-sync", "guildId", {
      name: "Discord Guild ID",
      hint: "The ID of the Discord guild/server to connect to.",
      scope: "world",
      config: true,
      type: String,
      default: ""
    });

    game.settings.register("foundry-vtt-discord-sync", "forumChannelId", {
      name: "Forum Channel ID",
      hint: "The ID of the forum channel to sync with Foundry.",
      scope: "world",
      config: true,
      type: String,
      default: ""
    });

    game.settings.register("foundry-vtt-discord-sync", "syncFrequency", {
      name: "Sync Frequency (minutes)",
      hint: "How often to check for new posts in minutes (default 5).",
      scope: "world",
      config: true,
      type: Number,
      default: 5
    });

    game.settings.register("foundry-vtt-discord-sync", "autoSyncEnabled", {
      name: "Auto Sync Enabled",
      hint: "Enable automatic syncing at intervals.",
      scope: "world",
      config: true,
      type: Boolean,
      default: false
    });

    game.settings.register("foundry-vtt-discord-sync", "discordApiUrl", {
      name: "Discord API Proxy URL (optional)",
      hint: "If set, all Discord API requests will be routed through this proxy to bypass browser CORS restrictions. Leave empty for direct API access.",
      scope: "world",
      config: true,
      type: String,
      default: ""
    });

    game.settings.registerMenu("foundry-vtt-discord-sync", "manualSync", {
      name: "Manual Sync",
      label: "Sync Now",
      hint: "Manually sync Discord posts.",
      type: ManualSyncAction,
      restricted: true
    });

    // Initialize the module
    console.log("Discord Sync Module initialized");
  }

  /**
   * Build and cache a DiscordApiClient instance using current settings.
   */
  _ensureApiClient() {
    if (this.apiClient) return this.apiClient;

    const token = game.settings.get("foundry-vtt-discord-sync", "discordToken");
    const apiUrl = game.settings.get("foundry-vtt-discord-sync", "discordApiUrl") || "https://discord.com/api/v10";

    this.apiClient = new DiscordApiClient(apiUrl, token);
    return this.apiClient;
  }

  /**
   * Manually trigger a sync with Discord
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
   * Start automatic synchronization at configured intervals
   */
  async startAutoSync() {
    const enabled = game.settings.get("foundry-vtt-discord-sync", "autoSyncEnabled");
    const frequency = game.settings.get("foundry-vtt-discord-sync", "syncFrequency");

    if (!enabled) return;

    // Clear any existing interval
    if (this.intervalId) {
      clearInterval(this.intervalId);
    }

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
   * Stop automatic synchronization
   */
  stopAutoSync() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
      console.log("Auto-sync stopped");
    }
  }
}

class ManualSyncAction extends FormApplication {
  render() {
    DiscordSync.prototype.manualSync();
  }
}

// Initialize the module when Foundry is ready
Hooks.once("ready", async function() {
  // Check that we're in a Foundry environment and game is initialized
  if (!game || !game.ready) {
    console.error("Discord Sync Module: Game not ready");
    return;
  }

  const discordSync = new DiscordSync();

  try {
    await discordSync.init();

    // Start auto sync if enabled
    await discordSync.startAutoSync();

    console.log("Discord Sync Module loaded successfully");

    // Create a custom settings tab for manual sync button
    Hooks.on("renderSettings", (app, html) => {
      const $settings = $(html);

      // Find the Discord Sync settings section by module name
      const discordSection = $settings.find('[data-module="foundry-vtt-discord-sync"]');

      if (discordSection && discordSection.length > 0) {
        // Create a manual sync button in the settings
        const syncButtonHtml = `
          <div class="form-group">
            <label>Manual Sync</label>
            <button id="manualSyncButton" type="button" class="discord-sync-manual-sync-button">Manually Sync Now</button>
            <p class="notes">Triggers an immediate synchronization with Discord.</p>
          </div>
        `;

        // Add button at the end of the section
        discordSection.append(syncButtonHtml);

        // Add click handler for the manual sync button
        $('#manualSyncButton').on('click', async function() {
          $(this).prop('disabled', true);
          $(this).text('Syncing...');

          try {
            await discordSync.manualSync();
            ui.notifications.info("Manual sync completed successfully!");
          } catch (error) {
            console.error("Manual sync failed:", error);
            ui.notifications.error(`Manual sync failed: ${error.message}`);
          } finally {
            $(this).prop('disabled', false);
            $(this).text('Manually Sync Now');
          }
        });
      }
    });
  } catch (error) {
    console.error("Failed to initialize Discord Sync module:", error);
    ui.notifications.error("Failed to initialize Discord Sync module: " + error.message);
  }
});

// Handle settings change for auto-sync toggle and frequency changes
Hooks.on("settingsChanged", async function(moduleName, settingKey, value) {
  if (moduleName === "foundry-vtt-discord-sync") {
    const discordSync = new DiscordSync();

    // Re-start auto sync with new configuration when needed
    if (settingKey === "autoSyncEnabled" || settingKey === "syncFrequency") {
      discordSync.stopAutoSync();
      await discordSync.startAutoSync();
    }
  }
});

// Export the module for Foundry VTT compatibility
export { DiscordSync };
