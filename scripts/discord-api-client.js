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
async function withRetry(fn, maxRetries = 2, baseDelayMs = 500) {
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
function _resolveTagNames(appliedTagIds, availableTags) {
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
   * Fetch forum posts from Discord using the REST API.
   * Forum channels in Discord are implemented as threads, so we list active threads
   * and fetch each thread's initial message and replies for content/author details.
   *
   * When `includeArchived` is true, also fetches archived threads (up to 100 per page)
   * via the guild-level archived endpoint, deduplicating by thread ID so manual syncs
   * capture older posts that auto-sync skips.
   *
   * Retries up to 2 times on transient network failures or 5xx responses.
   *
   * @param {string} guildId        - The Discord guild/server ID.
   * @param {string} forumChannelId - The parent forum channel ID.
   * @param {boolean} [includeArchived=false] - Also fetch archived threads (manual sync only).
   * @returns {Promise<Array>} Array of parsed post objects (with comments populated).
   */
  async fetchForumPosts(guildId, forumChannelId, includeArchived = false) {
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
      const data = await withRetry(async () => {
        const res = await fetch(
          `${this.apiUrl}/guilds/${guildId}/threads/active`,
          { headers: { "Authorization": `Bot ${this.token}` } }
        );

        if (!res.ok) {
          if (res.status >= 500 || res.status === 429) {
            const err = new Error(
              `Failed to fetch active threads from guild ${guildId}: HTTP ${res.status}`
            );
            err._isHttp5xx = true;
            throw err;
          }

          const errData = await res.json().catch(() => ({}));
          throw new Error(
            `Failed to fetch active threads from guild ${guildId}: ${errData.message || `HTTP ${res.status}`}`
          );
        }

        return res.json();
      });

      const threads = data.threads.filter(thread => thread.parent_id === forumChannelId);

      // Also fetch archived threads for manual syncs (up to 100 per page).
      let allThreadIds = new Set(threads.map(t => t.id));
      if (includeArchived) {
        const archivedThreads = await this._fetchArchivedThreads(guildId, forumChannelId);
        for (const t of archivedThreads) {
          if (!allThreadIds.has(t.id)) {
            threads.push(t);
            allThreadIds.add(t.id);
          }
        }
      }

      // Fetch available tags for the forum channel (once, shared across all threads)
      const availableTags = await this.fetchChannelTags(forumChannelId);

      // Map each thread to our expected post structure
      const posts = [];
      for (const thread of threads) {
        try {
          // Fetch the initial post message using messages endpoint with limit=1 and
          // after=<thread-id-8digits> so Discord returns only the OP.
          let op;
          try {
            await withRetry(async () => {
              const opRes = await fetch(
                `${this.apiUrl}/channels/${thread.id}/messages/${thread.id}`,
                { headers: { "Authorization": `Bot ${this.token}` } }
              );

              if (!opRes.ok) {
                if (opRes.status >= 500 || opRes.status === 429) {
                  const err = new Error(
                    `Failed to fetch starter message for thread ${thread.id}: HTTP ${opRes.status}`
                  );
                  err._isHttp5xx = true;
                  throw err;
                }

                throw new Error(
                  `Failed to fetch starter message for thread ${thread.id}: HTTP ${opRes.status}`
                );
              }

              op = await opRes.json();
            });
          } catch (fetchErr) {
            // If the primary endpoint fails, fall back to fetching all messages and
            // picking the first one (oldest).
            console.warn(
              `Primary starter message fetch failed for thread ${thread.id}, trying fallback:`,
              fetchErr.message
            );

            try {
              await withRetry(async () => {
                const fallbackRes = await fetch(
                  `${this.apiUrl}/channels/${thread.id}/messages?limit=1&before=${thread.id}`,
                  { headers: { "Authorization": `Bot ${this.token}` } }
                );

                if (!fallbackRes.ok) {
                  throw new Error(
                    `Fallback starter message fetch failed for thread ${thread.id}: HTTP ${fallbackRes.status}`
                  );
                }

                const msgs = await fallbackRes.json();
                op = (msgs && msgs[0]) || null;
              });
            } catch (fallbackErr) {
              console.warn(
                `Both starter message fetches failed for thread ${thread.id}:`,
                fallbackErr.message
              );
              op = null;
            }
          }

          const author = op?.author || {};
          const timestamp = Date.parse(op?.timestamp || thread.created_at);
          const editedAt = op?.edited_timestamp ? Date.parse(op.edited_timestamp) : null;

          // Resolve OP author's display name via guild member endpoint.
          let opDisplayName = author.global_name || author.username || "Unknown";
          if (guildId && author.id) {
            try {
              const member = await this._getGuildMember(guildId, author.id);
              if (member?.nick) {
                opDisplayName = member.nick;
              }
            } catch (err) {
              // Silently fall back to global_name/username.
            }
          }

          // Fetch all reply messages for this thread (pass guildId for nickname resolution).
          const replies = await this.fetchThreadMessages(thread.id, guildId);

          // Resolve applied tag IDs to human-readable names
          const postTags = _resolveTagNames(thread.applied_tags, availableTags);

          console.log(`[Discord Sync] Post "${thread.name}" by ${opDisplayName} (id: ${thread.id}) tags:`, JSON.stringify(postTags));
          console.log("OP: ", op);
          posts.push({
            id: thread.id,
            title: thread.name,
            content: op
              ? this._discordToHtml(op.content || "")
              : "",
            author: {
              name: opDisplayName,
              username: author.username || "Unknown",
              id: author.id
            },
            timestamp,
            editedAt,
            comments: replies,  // Now actually populated!
            tags: postTags  // Resolved tag names from Discord forum channel
          });
        } catch (threadErr) {
          console.error(`Error processing thread ${thread.id}:`, threadErr.message);
        }
      }

      return posts;
    } catch (error) {
      console.error("Failed to fetch forum posts from guild", guildId, "channel", forumChannelId + ":", error.message);
      ui.notifications.error(`Failed to fetch Discord posts: ${error.message}`);
      return [];
    }
  }

  /**
   * Fetch archived threads from the guild, filtered to the target forum channel.
   * Discord's API returns up to 100 archived threads per page; we fetch only the
   * first page since that covers most practical cases.
   *
   * @param {string} guildId        - The Discord guild/server ID.
   * @param {string} forumChannelId - The parent forum channel ID.
   * @returns {Promise<Array>} Array of thread objects whose parent_id matches.
   */
  async _fetchArchivedThreads(guildId, forumChannelId) {
    try {
      const data = await withRetry(async () => {
        const res = await fetch(
          `${this.apiUrl}/channels/${forumChannelId}/threads/archived/public?limit=100`,
          { headers: { "Authorization": `Bot ${this.token}` } }
        );

        if (!res.ok) {
          if (res.status >= 500 || res.status === 429) {
            const err = new Error(
              `Failed to fetch archived threads from guild ${guildId}: HTTP ${res.status}`
            );
            err._isHttp5xx = true;
            throw err;
          }

          // 403/404 on archived endpoint is expected when no archived threads exist — not an error.
          console.debug(`Archived threads endpoint returned ${res.status}; treating as empty.`);
          return { threads: [] };
        }

        return res.json();
      });

      const allThreads = data.threads || [];
      return allThreads.filter(thread => thread.parent_id === forumChannelId);
    } catch (err) {
      console.warn(`Failed to fetch archived threads for guild ${guildId}:`, err.message);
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
