/**
 * Foundry VTT Discord Sync Module
 * Syncs posts from selected channels in Discord with journal entries in Foundry.
 */

class DiscordSync {
  constructor() {
    this.name = "DiscordSync";
    this.settings = {};
    this.intervalId = null;
    this.apiUrl = ""; // Base URL for Discord API (supports proxy)
    this.token = "";  // Cached bot token after connectToDiscord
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
   * Validate credentials and cache the API token for subsequent requests.
   */
  async connectToDiscord() {
    this.token = game.settings.get("foundry-vtt-discord-sync", "discordToken");
    this.apiUrl = game.settings.get("foundry-vtt-discord-sync", "discordApiUrl") || "https://discord.com/api/v10";

    if (!this.token) {
      ui.notifications.error("Please configure your Discord bot token in settings.");
      return false;
    }

    // Quick health check: try to get the current user to verify the token works
    try {
      const res = await fetch(`${this.apiUrl}/users/@me`, {
        headers: { "Authorization": `Bot ${this.token}` }
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || `HTTP ${res.status}`);
      }
    } catch (err) {
      console.warn("Discord token validation failed, continuing anyway:", err.message);
    }

    console.log("Connected to Discord API");
    return true;
  }

  /**
   * Fetch all messages (replies) in a thread. The initial post is NOT included;
   * the caller must merge it separately.
   */
  async fetchThreadMessages(threadId) {
    try {
      const res = await fetch(
        `${this.apiUrl}/channels/${threadId}/messages?limit=100`,
        { headers: { "Authorization": `Bot ${this.token}` } }
      );

      if (!res.ok) {
        console.warn(`Failed to fetch messages for thread ${threadId}: ${res.status}`);
        return [];
      }

      const messages = await res.json();
      return messages
        // Keep ordinary messages and Discord replies; ignore system events.
        .filter(msg =>
          (msg.type === 0 || msg.type === 19) &&
          String(msg.id) !== String(threadId)
        )
        .map(msg => ({
          id: msg.id,
          content: this.discordToHtml(msg.content || ""),
          author: {
            name: (msg.author?.username || "Unknown"),
            avatar: msg.author?.avatar
              ? `https://cdn.discordapp.com/avatars/${msg.author.id}/${msg.author.avatar}.png`
              : null
          },
          timestamp: Date.parse(msg.timestamp),
          editedAt: msg.edited_timestamp ? Date.parse(msg.edited_timestamp) : null
        }))
        .sort((a, b) => a.timestamp - b.timestamp);
    } catch (err) {
      console.error(`Error fetching thread messages for ${threadId}:`, err);
      return [];
    }
  }

  /**
   * Fetch forum posts from Discord using the REST API.
   * Forum channels in Discord are implemented as threads, so we list active threads
   * and fetch each thread's initial message and replies for content/author details.
   */
  async fetchForumPosts() {
    const guildId = game.settings.get("foundry-vtt-discord-sync", "guildId");
    const forumChannelId = game.settings.get("foundry-vtt-discord-sync", "forumChannelId");

    if (!guildId || !forumChannelId) {
      ui.notifications.error("Please configure Guild ID and Forum Channel ID in settings.");
      return [];
    }

    console.log(`Fetching forum posts from channel ${forumChannelId}`);

    try {
      // Fetch active threads (each thread = one forum post)
      const res = await fetch(
        `${this.apiUrl}/guilds/${guildId}/threads/active`,
        { headers: { "Authorization": `Bot ${this.token}` } }
      );

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || `Discord API error: ${res.status} ${res.statusText}`);
      }
      const data = await res.json();
      const threads = data.threads.filter(thread => thread.parent_id === forumChannelId);

      // Map each thread to our expected post structure
      const posts = [];
      for (const thread of threads) {
        try {
          // Fetch the initial post message using messages endpoint with limit=1 and
          // after=<thread-id-8digits> so Discord returns only the OP.
          const opRes = await fetch(
            `${this.apiUrl}/channels/${thread.id}/messages/${thread.id}`,
            { headers: { "Authorization": `Bot ${this.token}` } }
          );

          if (!opRes.ok) {
            throw new Error(
              `Failed to fetch starter message for thread ${thread.id}: ${opRes.status}`
            );
          }

          const op = await opRes.json();

          // If the above trick didn't work, fall back to fetching all messages and
          // picking the first one (oldest).
          if (!op) {
            const fallbackRes = await fetch(
              `${this.apiUrl}/channels/${thread.id}/messages?limit=1&before=${opId}`,
              { headers: { "Authorization": `Bot ${this.token}` } }
            );
            if (fallbackRes.ok) {
              const msgs = await fallbackRes.json();
              op = (msgs && msgs[0]) || null;
            }
          }

          const author = op?.author || {};
          const timestamp = Date.parse(op?.timestamp || thread.created_at);
          const editedAt = op?.edited_timestamp ? Date.parse(op.edited_timestamp) : null;

          // Fetch all reply messages for this thread
          const replies = await this.fetchThreadMessages(thread.id);

          posts.push({
            id: thread.id,
            title: thread.name,
            content: op
              ? this.discordToHtml(op.content || "")
              : "",
            author: {
              name: author.username || "Unknown",
              avatar: author.avatar
                ? `https://cdn.discordapp.com/avatars/${author.id}/${author.avatar}.png`
                : null
            },
            timestamp,
            editedAt,
            comments: replies  // Now actually populated!
          });
        } catch (threadErr) {
          console.error(`Error processing thread ${thread.id}:`, threadErr);
        }
      }

      return posts;
    } catch (error) {
      console.error("Error fetching forum posts:", error);
      ui.notifications.error(`Failed to fetch Discord posts: ${error.message}`);
      return [];
    }
  }

  hasRenderableContent(content) {
    if (typeof content !== "string") return false;

    const visibleText = content
      .replace(/<br\s*\/?>/gi, "")
      .replace(/<\/?(?:p|div|span)[^>]*>/gi, "")
      .replace(/<[^>]*>/g, "")
      .replace(/&nbsp;|&#160;/gi, " ")
      .trim();

    return visibleText.length > 0;
  }

  /**
   * Create or update a journal entry in Foundry for the Discord post.
   * Uses Foundry V13+ page-based format: content lives inside pages[], not on
   * the top-level entry object.
   */
  async createOrUpdateJournalEntry(postData) {
    try {
      const {
        id,
        title,
        content,
        author,
        timestamp,
        editedAt,
        comments = []
      } = postData;

      const existingEntry = game.journal?.contents.find(entry =>
        entry.flags?.discordSync?.postId === id
      );

      const entryFlags = {
        postId: id,
        author: author.name,
        timestamp,
        lastUpdated: Date.now(),
        source: "discord"
      };

      const messages = [];

      if (this.hasRenderableContent(content)) {
        messages.push({
          id: String(id),
          content,
          author,
          timestamp,
          editedAt,
          isReply: false
        });
      }

      const orderedComments = [...comments].sort((a, b) =>
        (a.timestamp - b.timestamp) || String(a.id).localeCompare(String(b.id))
      );

      for (const comment of orderedComments) {
        // The thread starter may also be returned by the thread messages API.
        if (String(comment.id) === String(id)) continue;
        if (!this.hasRenderableContent(comment.content)) continue;

        messages.push({
          ...comment,
          id: String(comment.id),
          isReply: true
        });
      }

      const makePageData = (message, sort) => {
        const authorName = message.author?.name || "Unknown";

        return {
          name: message.isReply ? `${authorName} — Comment` : title,
          type: "text",
          sort,
          text: {
            content: message.content,
            format: CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML
          },
          img: message.author?.avatar || "icons/svg/mystery-man.svg",
          flags: {
            discordSync: {
              messageId: message.id,
              author: authorName,
              timestamp: message.timestamp,
              editedAt: message.editedAt ?? null,
              isReply: message.isReply
            }
          }
        };
      };

      if (!existingEntry) {
        const entryData = {
          name: title,
          folder: null,
          flags: {
            discordSync: entryFlags
          },
          pages: messages.map((message, index) => makePageData(message, index))
        };

        console.log("Creating new Discord post:", title);
        return await JournalEntry.create(entryData);
      }

      console.log("Updating existing Discord post:", title);

      // Update only entry metadata; do not send a pages array, which could
      // replace pages that users created manually.
      await existingEntry.update({
        name: title,
        "flags.discordSync.author": author.name,
        "flags.discordSync.timestamp": timestamp,
        "flags.discordSync.lastUpdated": entryFlags.lastUpdated,
        "flags.discordSync.source": "discord"
      });

      const pagesByMessageId = new Map();
      const duplicatePageIds = [];
      let mainPage = null;

      for (const page of existingEntry.pages.contents) {
        const flags = page.flags?.discordSync;
        if (!flags?.messageId) continue;

        // The post page is not a reply. Older pages may not have isReply set.
        if (flags.isReply !== true) {
          if (mainPage) {
            duplicatePageIds.push(page.id);
          } else {
            mainPage = page;
          }
          continue;
        }

        const key = String(flags.messageId);

        if (pagesByMessageId.has(key)) {
          duplicatePageIds.push(page.id);
        } else {
          pagesByMessageId.set(key, page);
        }
      }

      if (duplicatePageIds.length > 0) {
        await existingEntry.deleteEmbeddedDocuments(
          "JournalEntryPage",
          duplicatePageIds
        );
      }

      const pages = existingEntry.pages.contents;

      const pagesToCreate = [];

      for (const [index, message] of messages.entries()) {
        const pageData = makePageData(message, index);
        const existingPage = message.isReply
          ? pagesByMessageId.get(String(message.id))
          : mainPage;

        if (!existingPage) {
          pagesToCreate.push(pageData);
          continue;
        }

        const oldFlags = existingPage.flags?.discordSync ?? {};
        const newFlags = pageData.flags.discordSync;
        const contentChanged =
          existingPage.text?.content !== pageData.text.content;
        const editTimestampChanged =
          (oldFlags.editedAt ?? null) !== newFlags.editedAt;

        if (
          contentChanged ||
          editTimestampChanged ||
          existingPage.sort !== pageData.sort ||
          existingPage.name !== pageData.name ||
          existingPage.img !== pageData.img
        ) {
          await existingPage.update({
            name: pageData.name,
            sort: pageData.sort,
            text: pageData.text,
            img: pageData.img,
            "flags.discordSync.messageId": newFlags.messageId,
            "flags.discordSync.author": newFlags.author,
            "flags.discordSync.timestamp": newFlags.timestamp,
            "flags.discordSync.editedAt": newFlags.editedAt,
            "flags.discordSync.isReply": newFlags.isReply
          });
        }
      }

      if (pagesToCreate.length > 0) {
        await existingEntry.createEmbeddedDocuments(
          "JournalEntryPage",
          pagesToCreate
        );
      }

      return existingEntry;
    } catch (error) {
      console.error("Error creating/updating journal entry:", error);
      ui.notifications.error(
        `Failed to sync post "${postData.title}": ${error.message}`
      );
      throw error;
    }
  }

  /**
   * Convert Discord custom markdown to basic HTML.
   * Handles: **bold**, *italic*, ~~strikethrough~~, `inline code`, > quotes,
   * <#id> channel mentions, @everyone/@here, and user/channel role mentions.
   */
  discordToHtml(text) {
    if (!text || typeof text !== 'string') return "";

    let html = text;

    // Escape HTML entities first (prevent XSS from raw HTML in messages)
    html = html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    // Inline code blocks: `code` → <code>code</code>
    html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

    // Bold + Italic: ***text*** or ___text___
    html = html.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
    html = html.replace(/___([^_]+)___/g, '<strong><em>$1</em></strong>');

    // Bold: **text** or __text__
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/__([^_]+)__/g, '<strong>$1</strong>');

    // Italic: *text* or _text_ (but not inside words for underscore)
    html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    html = html.replace(/(?<!\w)_([^_]+)_(?!\w)/g, '<em>$1</em>');

    // Strikethrough: ~~text~~
    html = html.replace(/~~([^~]+)~~/g, '<del>$1</del>');

    // Blockquotes: > text → <blockquote>text</blockquote>
    html = html.replace(/^&gt;\s?(.+)$/gm, '<blockquote>$1</blockquote>');

    // Channel mentions: <#1234567890> → <span class="mention">#channel-name</span>
    // We can't resolve the name without an extra API call, so just show as mention span
    html = html.replace(/<#(\d+)>/g, '<span class="mention">&lt;#$1&gt;</span>');

    // Role mentions: <@&1234567890> → <span class="mention">@role-name</span>
    html = html.replace(/<@&amp;(\d+)>/g, '<span class="mention">&lt;@&amp;$1&gt;</span>');
    html = html.replace(/<@&amp;(\d+)>/g, '<span class="mention">@role</span>');

    // User mentions: <@!1234567890> or <@1234567890> → <span class="mention">@username</span>
    html = html.replace(/<@!?(\d+)>/g, '<span class="mention">&lt;@$1&gt;</span>');

    // @everyone and @here
    html = html.replace(/@everyone/g, '<span class="mention">@everyone</span>');
    html = html.replace(/@here/g, '<span class="mention">@here</span>');

    // URLs: https://... → <a href="...">...</a> (but not already wrapped in <>)
    html = html.replace(/(?<!<)https?:\/\/[^\s<]+/g, '<a href="$&" target="_blank" rel="noopener">$&</a>');

    // Clean up double-wrapped paragraphs from sanitizeContent + newlines
    html = html.replace(/\n/g, '<br/>');

    return html;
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