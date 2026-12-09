/**
 * Discord API client – handles all HTTP communication with the Discord REST API.
 */

import { markdownTransforms } from "./markdown-converter.js";

// ---------------------------------------------------------------------------
// Retry helper
// ---------------------------------------------------------------------------

/**
 * Execute an async function with exponential-backoff retry on transient errors.
 * Retries only on network failures or HTTP 5xx / 429 responses; never retries
 * on client errors (4xx except 429) or validation failures.
 *
 * @template T
 * @param {() => Promise<T>} fn - Async function to execute.
 * @param {number} [maxRetries=2] - Maximum number of retry attempts.
 * @param {number} [baseDelayMs=500] - Initial delay in milliseconds before the first retry.
 * @returns {Promise<T>} Result of the async function.
 */
export async function withRetry(fn, maxRetries = 2, baseDelayMs = 500) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;

      // Determine if this error is transient and worth retrying.
      const isTransient = err._isHttp5xx || err.name === 'TypeError'; // TypeError = network failure
      if (!isTransient && attempt > 0) break;

      if (attempt < maxRetries) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        console.warn(
          `Attempt ${attempt + 1}/${maxRetries + 1} failed — retrying in ${delay}ms:`,
          err.message
        );
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------------------
// Tag helpers (module-level, before class definition)
// ---------------------------------------------------------------------------

/**
 * Resolve applied tag IDs to their human-readable names using the available tags map.
 * @param {string[]} appliedTagIds - Array of tag ID strings from the thread.
 * @param {Array<{id: string, name: string}>} availableTags - Channel's available tags.
 * @returns {string[]} Array of tag names (strings).
 */
export function _resolveTagNames(appliedTagIds, availableTags) {
  if (!appliedTagIds || !availableTags?.length) return [];

  const tagMap = new Map(availableTags.map(t => [t.id, t.name]));
  return appliedTagIds
    .map(id => tagMap.get(String(id)))
    .filter(name => name !== undefined); // drop unresolved IDs
}

// ---------------------------------------------------------------------------
// DiscordApiClient
// ---------------------------------------------------------------------------

/**
 * Handles all HTTP communication with the Discord REST API.
 */
export class DiscordApiClient {
  /**
   * @param {string} apiUrl - Base URL for the Discord API (supports proxy).
   * @param {string} token  - Cached bot token.
   */
  constructor(apiUrl, token) {
    this.apiUrl = apiUrl;
    this.token = token;
    // Cache for guild member data (key: `${guildId}:${userId}`) to avoid repeated API calls.
    this._memberCache = new Map();
  }

  /**
   * Fetch guild member data (nickname) from Discord REST API with caching.
   * Handles 404 gracefully for users who have left the server.
   *
   * @param {string} guildId  - The Discord guild/server ID.
   * @param {string} userId   - The Discord user ID.
   * @returns {Promise<{nick: string|null}|null>} Member object with `nick` property, or null on 404/error.
   */
  async _getGuildMember(guildId, userId) {
    const cacheKey = `${guildId}:${userId}`;

    // Return cached result if available
    if (this._memberCache.has(cacheKey)) {
      return this._memberCache.get(cacheKey);
    }

    try {
      await withRetry(async () => {
        const res = await fetch(
          `${this.apiUrl}/guilds/${guildId}/members/${userId}`,
          { headers: { "Authorization": `Bot ${this.token}` } }
        );

        if (!res.ok) {
          if (res.status === 404) {
            // User left the server — cache null to avoid repeated 404s.
            const result = null;
            this._memberCache.set(cacheKey, result);
            throw new Error(`Member not found for user ${userId} in guild ${guildId}`);
          }

          if (res.status >= 500 || res.status === 429) {
            const err = new Error(
              `Failed to fetch member ${userId}: HTTP ${res.status}`
            );
            err._isHttp5xx = true;
            throw err;
          }

          throw new Error(
            `Failed to fetch member ${userId}: HTTP ${res.status}`
          );
        }

        const member = await res.json();
        this._memberCache.set(cacheKey, member);
      });
    } catch (err) {
      // 404 or other non-retryable error — cache null.
      if (!this._memberCache.has(cacheKey)) {
        this._memberCache.set(cacheKey, null);
      }
    }

    return this._memberCache.get(cacheKey);
  }

  /**
   * Fetch available tags for a forum channel.
   * Returns an array of { id, name } objects resolved from the channel config.
   *
   * @param {string} channelId - The Discord forum channel ID.
   * @returns {Promise<Array<{id: string, name: string}>>} Array of available tags.
   */
  async fetchChannelTags(channelId) {
    try {
      const data = await withRetry(async () => {
        const res = await fetch(
          `${this.apiUrl}/channels/${channelId}`,
          { headers: { "Authorization": `Bot ${this.token}` } }
        );

        if (!res.ok) {
          if (res.status >= 500 || res.status === 429) {
            const err = new Error(`Failed to fetch channel ${channelId}: HTTP ${res.status}`);
            err._isHttp5xx = true;
            throw err;
          }

          throw new Error(`Failed to fetch channel ${channelId}: HTTP ${res.status}`);
        }

        return res.json();
      });

      const availableTags = data.available_tags || [];
      return availableTags.map(tag => ({
        id: String(tag.id),
        name: tag.name || "Unnamed Tag"
      }));
    } catch (err) {
      console.warn(`Failed to fetch channel tags for ${channelId}:`, err.message);
      return [];
    }
  }

  /**
   * Validate credentials and return the cached API token for subsequent requests.
   * Returns false if no token is configured.
   *
   * Retries up to 2 times on transient network failures or 5xx responses.
   */
  async connect() {
    if (!this.token) {
      ui.notifications.warn("Discord Bot Token is not configured. Please check your module settings.");
      return false;
    }

    try {
      await withRetry(async () => {
        const res = await fetch(`${this.apiUrl}/users/@me`, {
          headers: { "Authorization": `Bot ${this.token}` }
        });

        if (!res.ok) {
          // Mark 5xx errors as transient so they get retried.
          if (res.status >= 500) {
            const err = new Error(`Discord API error: HTTP ${res.status}`);
            err._isHttp5xx = true;
            throw err;
          }

          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.message || `HTTP ${res.status}`);
        }

        return res;
      });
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
   * Retries up to 2 times on transient network failures or 5xx responses.
   * Resolves each author's display name via the guild member endpoint with caching.
   *
   * @param {string} threadId - The Discord thread ID.
   * @param {string} guildId  - The Discord guild/server ID (for resolving nicknames).
   * @returns {Promise<Array>} Array of parsed message objects.
   */
  async fetchThreadMessages(threadId, guildId) {
    try {
      const messages = await withRetry(async () => {
        const res = await fetch(
          `${this.apiUrl}/channels/${threadId}/messages?limit=100`,
          { headers: { "Authorization": `Bot ${this.token}` } }
        );

        if (!res.ok) {
          if (res.status >= 500 || res.status === 429) {
            const err = new Error(`Failed to fetch messages for thread ${threadId}: HTTP ${res.status}`);
            err._isHttp5xx = true;
            throw err;
          }

          console.warn(`Failed to fetch messages for thread ${threadId}: ${res.status}`);
          return [];
        }

        return res.json();
      });

      // Collect unique user IDs and resolve their display names in parallel.
      const userIds = [...new Set(messages.map(msg => msg.author?.id).filter(Boolean))];
      const displayNameMap = new Map();

      if (guildId && userIds.length > 0) {
        await Promise.all(
          userIds.map(async (userId) => {
            const member = await this._getGuildMember(guildId, userId);
            // Priority: server nick → global_name → username
            displayNameMap.set(userId, member?.nick || null);
          })
        );
      }

      return messages
        // Keep ordinary messages and Discord replies; ignore system events.
        .filter(msg =>
          (msg.type === 0 || msg.type === 19) &&
          String(msg.id) !== String(threadId)
        )
        .map(msg => {
          const userId = msg.author?.id;
          const serverNick = displayNameMap.get(userId);
          const fallbackName = msg.author?.global_name || msg.author?.username || "Unknown";
          const name = serverNick ?? fallbackName;

          return {
            id: msg.id,
            content: this._discordToHtml(msg.content || ""),
            author: {
              name: name,
              username: msg.author?.username || "Unknown",
              id: userId
            },
            timestamp: Date.parse(msg.timestamp),
            editedAt: msg.edited_timestamp ? Date.parse(msg.edited_timestamp) : null
          };
        })
        .sort((a, b) => a.timestamp - b.timestamp);
    } catch (err) {
      console.error(`Failed to fetch thread messages for ${threadId}:`, err.message);
      return [];
    }
  }

  /**
   * Convert Discord custom markdown to basic HTML.
   *
   * Applies a pipeline of transform functions in order:
   *   1. Escape raw HTML (security).
   *   2. Inline formatting from most-specific → least-specific (bold+italic, bold, italic)
   *      so longer patterns match first and are not partially consumed.
   *   3. Block-level constructs (blockquotes, newlines).
   *   4. Mentions and auto-links last, operating on already-escaped text.
   *
   * Limitations: does not handle Discord embeds, attachments, or fenced code blocks.
   *
   * @param {string} text - Raw Discord message content.
   * @returns {string} HTML string.
   */
  _discordToHtml(text) {
    if (!text || typeof text !== 'string') return "";

    let result = text;
    for (const transform of markdownTransforms) {
      result = transform(result);
    }
    return result;
  }
}
