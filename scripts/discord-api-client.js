/**
 * Discord API client – handles all HTTP communication with the Discord REST API.
 * Extracted from initialize.js as a standalone module.
 */

export class DiscordApiClient {
  /**
   * @param {string} apiUrl - Base URL for the Discord API (supports proxy).
   * @param {string} token  - Cached bot token.
   */
  constructor(apiUrl, token) {
    this.apiUrl = apiUrl;
    this.token = token;
  }

  /**
   * Validate credentials and return the cached API token for subsequent requests.
   * Returns false if no token is configured.
   */
  async connect() {
    if (!this.token) {
      ui.notifications.warn("Discord Bot Token is not configured. Please check your module settings.");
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
   *
   * @param {string} threadId - The Discord thread ID.
   * @returns {Promise<Array>} Array of parsed message objects.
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
          content: this._discordToHtml(msg.content || ""),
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
   *
   * @param {string} guildId     - The Discord guild/server ID.
   * @param {string} forumChannelId - The parent forum channel ID.
   * @returns {Promise<Array>} Array of parsed post objects (with comments populated).
   */
  async fetchForumPosts(guildId, forumChannelId) {
    // Sanitize numeric IDs to prevent API errors from malformed input
    guildId = String(guildId || "").replace(/\D/g, "");
    forumChannelId = String(forumChannelId || "").replace(/\D/g, "");

    if (!guildId) {
      ui.notifications.warn("Guild ID is missing or invalid. It must be a numeric value.");
      return [];
    }
    if (!forumChannelId) {
      ui.notifications.warn("Forum Channel ID is missing or invalid. It must be a numeric value.");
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
              `${this.apiUrl}/channels/${thread.id}/messages?limit=1&before=${thread.id}`,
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
              ? this._discordToHtml(op.content || "")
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

  /**
   * Convert Discord custom markdown to basic HTML.
   * Handles: **bold**, *italic*, ~~strikethrough~~, `inline code`, > quotes,
   * <#id> channel mentions, @everyone/@here, and user/channel role mentions.
   *
   * @param {string} text - Raw Discord message content.
   * @returns {string} HTML string.
   */
  _discordToHtml(text) {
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
}
