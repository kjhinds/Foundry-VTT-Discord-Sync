/**
 * Foundry VTT Discord Sync Module – Initialization Entry Point
 *
 * This file is purely the initialization/bootstrapping glue. All business logic
 * lives in separate modules (sync-engine, discord-api-client, journal-manager, etc.).
 */

import { DiscordSync } from "./sync-engine.js";
import { registerSettings } from "./settings-manager.js";
import { registerSettingsUI } from "./ui-manager.js";
import { setDiscordSyncInstance, getDiscordSyncInstance } from "./module-state.js";

/**
 * Initialize the module when Foundry is ready.
 */
Hooks.once("ready", async function () {
  if (!game.user.isGM) return; // Only the GM should initialize the module  

  // Check that we're in a Foundry environment and game is initialized
  if (!game || !game.ready) {
    console.error("Discord Sync Module: Game not ready");
    return;
  }

  const discordSync = new DiscordSync();

  try {
    // Register settings synchronously before any async work begins.
    registerSettings();
  } catch (error) {
    console.error("Failed to register module settings:", error);
    ui.notifications.error("Failed to register module settings: " + error.message);
    return;
  }

  try {
    // Start auto-sync if enabled (runs after settings are registered).
    await discordSync.startAutoSync();

    // Wire up the manual sync button in the settings section.
    registerSettingsUI(discordSync);

    // Expose discordSync via the module-state accessor so other modules can reach it.
    setDiscordSyncInstance(discordSync);

    console.log("Discord Sync Module loaded successfully");
  } catch (error) {
    console.error("Failed to initialize Discord Sync module:", error);
    ui.notifications.error("Failed to initialize Discord Sync module: " + error.message);
  }

  // If auto-sync is enabled, trigger the first sync 1 minute after world load.
  const autoSyncEnabled = game.settings.get("foundry-vtt-discord-sync", "autoSyncEnabled");
  if (autoSyncEnabled) {
    setTimeout(async () => {
      console.log("[Discord Sync] Triggering initial auto-sync 1 minute after world load...");
      try {
        await discordSync.manualSync();
        console.log("[Discord Sync] Initial auto-sync completed.");
      } catch (error) {
        console.error("[Discord Sync] Initial auto-sync failed:", error);
      }
    }, 60000); // 1 minute
  }
});

/**
 * Handle settings changes for auto-sync toggle and frequency.
 * Delegates lifecycle management to the singleton instance so that
 * startAutoSync() and stopAutoSync() always operate on the same object.
 */
Hooks.on("settingsChanged", function (moduleName, settingKey) {
  if (!game.user.isGM) return; // Only the GM should manage auto-sync
  if (moduleName !== "foundry-vtt-discord-sync") return;

  const discordSync = getDiscordSyncInstance();
  if (!discordSync) return;

  // Restart auto-sync when relevant settings change
  if (settingKey === "autoSyncEnabled" || settingKey === "syncFrequency") {
    discordSync.onSettingsChanged();
  }
});

// Re-export for compatibility
export { DiscordSync };
