/**
 * Forum post fetcher – orchestrates multi-step Discord API calls to assemble
 * complete forum posts (thread + starter message + replies) into the structure
 * expected by the journal manager.
 */

import { _resolveTagNames } from "./discord-api-client.js";

// ---------------------------------------------------------------------------
// ForumPostFetcher
// ---------------------------------------------------------------------------

/**
 * Orchestrates fetching and assembling a full forum post from Discord's
 * thread-based API. Delegates individual HTTP calls to a shared DiscordApiClient.
 */
export class ForumPostFetcher {
  /**
   * @param {import("./discord-api-client.js").DiscordApiClient} apiClient – Shared API client instance.
   */
  constructor(apiClient) {
    this.apiClient = apiClient;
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
      const data = await this._withRetry(async () => {
        const res = await fetch(
          `${this.apiClient.apiUrl}/guilds/${guildId}/threads/active`,
          { headers: { "Authorization": `Bot ${this.apiClient.token}` } }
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
      const availableTags = await this.apiClient.fetchChannelTags(forumChannelId);

      // Map each thread to our expected post structure
      const posts = [];
      for (const thread of threads) {
        try {
          // Fetch the initial post message using messages endpoint with limit=1 and
          // after=<thread-id-8digits> so Discord returns only the OP.
          let op;
          try {
            await this._withRetry(async () => {
              const opRes = await fetch(
                `${this.apiClient.apiUrl}/channels/${thread.id}/messages/${thread.id}`,
                { headers: { "Authorization": `Bot ${this.apiClient.token}` } }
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
              await this._withRetry(async () => {
                const fallbackRes = await fetch(
                  `${this.apiClient.apiUrl}/channels/${thread.id}/messages?limit=1&before=${thread.id}`,
                  { headers: { "Authorization": `Bot ${this.apiClient.token}` } }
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
              const member = await this.apiClient._getGuildMember(guildId, author.id);
              if (member?.nick) {
                opDisplayName = member.nick;
              }
            } catch (err) {
              // Silently fall back to global_name/username.
            }
          }

          // Fetch all reply messages for this thread (pass guildId for nickname resolution).
          const replies = await this.apiClient.fetchThreadMessages(thread.id, guildId);

          // Resolve applied tag IDs to human-readable names
          const postTags = _resolveTagNames(thread.applied_tags, availableTags);

          console.log(`[Discord Sync] Post "${thread.name}" by ${opDisplayName} (id: ${thread.id}) tags:`, JSON.stringify(postTags));
          posts.push({
            id: thread.id,
            title: thread.name,
            content: op
              ? this.apiClient._discordToHtml(op.content || "")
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
      const data = await this._withRetry(async () => {
        const res = await fetch(
          `${this.apiClient.apiUrl}/channels/${forumChannelId}/threads/archived/public?limit=100`,
          { headers: { "Authorization": `Bot ${this.apiClient.token}` } }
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
   * Execute an async function with exponential-backoff retry on transient errors.
   * Delegates to the shared `withRetry` logic from discord-api-client.js by
   * re-implementing here to avoid circular imports.
   *
   * @template T
   * @param {() => Promise<T>} fn - Async function to execute.
   * @param {number} [maxRetries=2] - Maximum number of retry attempts.
   * @param {number} [baseDelayMs=500] - Initial delay in milliseconds before the first retry.
   * @returns {Promise<T>} Result of the async function.
   */
  async _withRetry(fn, maxRetries = 2, baseDelayMs = 500) {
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
}
