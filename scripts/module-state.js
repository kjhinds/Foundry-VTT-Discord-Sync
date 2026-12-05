/**
 * Module-level singleton state for the Discord Sync module.
 * Provides a clean accessor pattern instead of polluting window._*.
 */

let _instance = null;

/**
 * Set the global DiscordSync instance after initialization.
 * @param {object} instance - The DiscordSync singleton.
 */
export function setDiscordSyncInstance(instance) {
  _instance = instance;
}

/**
 * Retrieve the current DiscordSync singleton, or null if not yet initialized.
 * @returns {object|null}
 */
export function getDiscordSyncInstance() {
  return _instance;
}
