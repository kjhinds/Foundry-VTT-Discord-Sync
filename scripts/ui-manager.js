/**
 * UI Manager – handles all Foundry settings UI wiring for the Discord Sync module.
 * Extracted from initialize.js to keep the DiscordSync class focused on sync orchestration.
 */

/**
 * Register the manual sync button inside the module's settings section.
 *
 * @param {DiscordSync} discordSync - The DiscordSync instance (must have manualSync).
 */
export function registerSettingsUI(discordSync) {
  Hooks.on("renderSettings", (app, html) => {
    const $settings = $(html);
    const discordSection = $settings.find('[data-module="foundry-vtt-discord-sync"]');

    if (!discordSection || discordSection.length === 0) return;

    const syncButtonHtml = `
      <div class="form-group">
        <label>Manual Sync</label>
        <button id="manualSyncButton" type="button" class="discord-sync-manual-sync-button">Manually Sync Now</button>
        <p class="notes">Triggers an immediate synchronization with Discord.</p>
      </div>
    `;

    discordSection.append(syncButtonHtml);

    $('#manualSyncButton').on('click', async () => {
      const $btn = $('#manualSyncButton').prop('disabled', true).text('Syncing...');

      try {
        await discordSync.manualSync();
        ui.notifications.info("Manual sync completed successfully!");
      } catch (error) {
        console.error("Manual sync failed:", error);
        ui.notifications.error(`Manual sync failed: ${error.message}`);
      } finally {
        $btn.prop('disabled', false).text('Manually Sync Now');
      }
    });
  });
}
