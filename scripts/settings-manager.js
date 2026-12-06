/**
 * Foundry VTT Discord Sync Module
 * Settings registration for the Discord Sync module.
 */

import { getDiscordSyncInstance } from "./module-state.js";

const MODULE_ID = "foundry-vtt-discord-sync";

/**
 * Register all module settings and menus with Foundry VTT.
 *
 * This function must be called synchronously during module initialization,
 * before any async operations (e.g., startAutoSync) begin, to ensure that
 * setting values are available when the Discord client connects.
 *
 * Registered settings:
 * - discordToken       : Discord bot authentication token
 * - guildId            : Target Discord server/guild ID
 * - forumChannelId     : Forum channel to sync from
 * - syncFrequency      : Auto-sync interval in minutes (default 5)
 * - autoSyncEnabled    : Toggle for automatic syncing
 * - discordApiUrl      : Optional CORS proxy URL
 * - manualSync         : Settings menu action that triggers a one-off sync
 */
export function registerSettings() {
  game.settings.register(MODULE_ID, "discordToken", {
    name: "Discord Bot Token",
    hint: "Your Discord bot token for accessing the server.",
    scope: "world",
    config: true,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "guildId", {
    name: "Discord Guild ID",
    hint: "The ID of the Discord guild/server to connect to.",
    scope: "world",
    config: true,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "forumChannelId", {
    name: "Forum Channel ID",
    hint: "The ID of the forum channel to sync with Foundry.",
    scope: "world",
    config: true,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "syncFrequency", {
    name: "Sync Frequency (minutes)",
    hint: "How often to check for new posts in minutes (default 60).",
    scope: "world",
    config: true,
    type: Number,
    default: 60
  });

  game.settings.register(MODULE_ID, "autoSyncEnabled", {
    name: "Auto Sync Enabled",
    hint: "Enable automatic syncing at intervals.",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });

  game.settings.register(MODULE_ID, "discordApiUrl", {
    name: "Discord API Proxy URL (optional)",
    hint: "If set, all Discord API requests will be routed through this proxy to bypass browser CORS restrictions. Leave empty for direct API access.",
    scope: "world",
    config: true,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "rootFolderName", {
    name: "Root Folder Name (optional)",
    hint: "If set, tag folders will be created as children of this folder instead of at the root level. The folder will be created automatically if it does not exist.",
    scope: "world",
    config: true,
    type: String,
    default: ""
  });

  game.settings.register(MODULE_ID, "lastSessionJournalName", {
    name: "Last Session Journal Name",
    hint: "The name for the auto-generated 'Last Session' journal entry. Leave blank to disable.",
    scope: "world",
    config: true,
    type: String,
    default: "Last Session"
  });

  game.settings.registerMenu(MODULE_ID, "manualSync", {
    name: "Manual Sync",
    label: "Sync Now",
    hint: "Manually sync Discord posts.",
    type: ManualSyncAction,
    restricted: true
  });
}

/**
 * Action class for the manual sync settings menu entry.
 */
class ManualSyncAction extends FormApplication {
  render() {
    // Triggered when the user clicks "Sync Now" in module settings.
    // The actual DiscordSync instance is registered via module-state.js.
    const discordSync = getDiscordSyncInstance();
    if (discordSync) {
      discordSync.manualSync();
    }
  }
}

export { MODULE_ID, ManualSyncAction };
