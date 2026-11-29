/**
 * Foundry VTT Discord Sync Module
 * Syncs posts from selected channels in Discord with journal entries in Foundry.
 */

class DiscordSync {
  constructor() {
    this.name = "DiscordSync";
    this.settings = {};
    this.intervalId = null;
    this.discordClient = null; // Will be initialized when needed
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
   * Simulate Discord client connection (in a real implementation, we would use discord.js or similar)
   */
  async connectToDiscord() {
    const token = game.settings.get("foundry-vtt-discord-sync", "discordToken");

    if (!token) {
      ui.notifications.error("Please configure your Discord bot token in settings.");
      return false;
    }

    // In a real implementation, we would initialize the Discord client here
    console.log("Connected to Discord using token:", token.substring(0, 5) + "...");
    return true;
  }

  /**
   * Fetch forum posts from Discord (simulated for now)
   */
  async fetchForumPosts() {
    const guildId = game.settings.get("foundry-vtt-discord-sync", "guildId");
    const forumChannelId = game.settings.get("foundry-vtt-discord-sync", "forumChannelId");

    if (!guildId || !forumChannelId) {
      ui.notifications.error("Please configure Guild ID and Forum Channel ID in settings.");
      return [];
    }

    // In a real implementation, we would use the Discord API to fetch posts
    console.log(`Fetching forum posts from channel ${forumChannelId} in guild ${guildId}`);

    try {
      // Simulate fetching data with proper mock data structure that matches expected format
      const mockPosts = [
        {
          id: "1234567890",
          title: "Important Quest Update",
          content: "<p>This is the main content of the quest post.</p><p>It can contain multiple paragraphs and even HTML formatting!</p>",
          author: { name: "NPC Name", avatar: null },
          timestamp: Date.now(),
          comments: [
            {
              id: "9876543210",
              content: "<p>I have a question about this quest.</p>",
              author: { name: "Player 1" },
              timestamp: Date.now() - 3600000
            },
            {
              id: "5555555555",
              content: "<p>Let me check the rules on that.</p>",
              author: { name: "GM" },
              timestamp: Date.now() - 1800000
            }
          ]
        },
        {
          id: "2345678901",
          title: "New Location Uncovered",
          content: "<p>We've discovered a new location on the map!</p><p>It's hidden behind some ancient ruins.</p>",
          author: { name: "Explorer", avatar: null },
          timestamp: Date.now() - 7200000,
          comments: []
        }
      ];

      return mockPosts;
    } catch (error) {
      console.error("Error fetching forum posts:", error);
      ui.notifications.error(`Failed to fetch Discord posts: ${error.message}`);
      return [];
    }
  }

  /**
   * Create or update a journal entry in Foundry for the Discord post
   */
  async createOrUpdateJournalEntry(postData) {
    try {
      const { id, title, content, author, timestamp, comments } = postData;

      // Search for existing journal entries with the same Discord ID 
      let existingEntry = null;
      
      // Use proper Foundry VTT 14 API for finding journal entries
      if (game.journal) {
        existingEntry = game.journal.contents.find(entry =>
          entry.flags?.discordSync?.postId === id
        );
      }

      const entryData = {
        name: title,
        content: this.sanitizeContent(content) || "",  // Ensure content is properly formatted
        folder: null, // We can add a folder for Discord posts later
        flags: {
          discordSync: {
            postId: id,
            author: author.name,
            timestamp: timestamp,
            lastUpdated: Date.now(),
            source: "discord"
          }
        },
        pages: []
      };

      // Add comments as journal pages (if any)
      if (comments && comments.length > 0) {
        entryData.pages = comments.map(comment => ({
          name: `${comment.author.name} - Comment`,
          type: "text",
          text: {
            content: this.sanitizeContent(comment.content) || "",  // Ensure comment content is properly formatted
            format: CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML
          },
          flags: {
            discordSync: {
              commentId: comment.id,
              author: comment.author.name,
              timestamp: comment.timestamp
            }
          }
        }));
      }

      let journalEntry;

      if (existingEntry) {
        // Update existing entry using the proper API for Foundry VTT 14+
        console.log("Updating existing Discord post:", title);
        
        // Use Document.update() which is the correct method in Foundry VTT 14
        journalEntry = await existingEntry.update(entryData);
      } else {
        // Create new entry using the proper API for Foundry VTT 14+
        console.log("Creating new Discord post:", title);
        
        // Use Document.create() which is the correct method in Foundry VTT 14
        journalEntry = await JournalEntry.create(entryData);
      }

      ui.notifications.info(`Synced: ${title}`);
      return journalEntry;
    } catch (error) {
      console.error("Error creating/updating journal entry:", error);
      ui.notifications.error(`Failed to sync post "${postData.title}": ${error.message}`);
      throw error;
    }
  }

  /**
   * Helper function to safely render content in Foundry VTT
   */
  sanitizeContent(content) {
    // Basic sanitization for HTML content, but preserve legitimate formatting
    if (!content || typeof content !== 'string') return "";

    // If it's already valid HTML with common tags (like <p>, <br/>, etc.), keep it as is
    const htmlPattern = /<[^>]*>/;
    if (htmlPattern.test(content)) {
      return content;
    }

    // For plain text, convert to proper format for Foundry VTT
    return `<p>${content.replace(/\n/g, '</p><p>')}</p>`;
  }

  /**
   * Manually trigger a sync with Discord
   */
  async manualSync() {
    // Connect to Discord (simulated for now)
    const connected = await this.connectToDiscord();
    if (!connected) return;

    // Fetch posts from forum channel
    const posts = await this.fetchForumPosts();

    if (posts.length === 0) {
      ui.notifications.info("No new posts found.");
      return;
    }

    // Create/update journal entries for each post
    for (const post of posts) {
      try {
        await this.createOrUpdateJournalEntry(post);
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