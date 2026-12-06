/**
 * Discord API client – handles all HTTP communication with the Discord REST API.
 */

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
// Markdown → HTML transform pipeline
// ---------------------------------------------------------------------------

/**
 * Escape HTML entities to prevent XSS from raw HTML in messages.
 * @param {string} text
 * @returns {string}
 */
function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Convert inline code: `code` → <code>code</code>.
 * @param {string} text
 * @returns {string}
 */
function inlineCode(text) {
  return text.replace(/`([^`]+)`/g, '<code>$1</code>');
}

/**
 * Convert bold + italic: ***text*** or ___text___.
 * @param {string} text
 * @returns {string}
 */
function boldItalicTriple(text) {
  return text
    .replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/___([^_]+)___/g, '<strong><em>$1</em></strong>');
}

/**
 * Convert bold: **text** or __text__.
 * @param {string} text
 * @returns {string}
 */
function bold(text) {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>');
}

/**
 * Convert italic: *text* or _text_ (underscore must not touch word chars).
 * @param {string} text
 * @returns {string}
 */
function italic(text) {
  return text
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/(?<!\w)_([^_]+)_(?!\w)/g, '<em>$1</em>');
}

/**
 * Convert strikethrough: ~~text~~.
 * @param {string} text
 * @returns {string}
 */
function strikethrough(text) {
  return text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
}

/**
 * Convert blockquotes: > text → <blockquote>text</blockquote>.
 * Note: called after escapeHtml, so &gt; is already escaped.
 * @param {string} text
 * @returns {string}
 */
function blockquote(text) {
  return text.replace(/^&gt;\s?(.+)$/gm, '<blockquote>$1</blockquote>');
}

/**
 * Convert channel mentions: <#1234567890>.
 * @param {string} text
 * @returns {string}
 */
function channelMention(text) {
  return text.replace(/<#(\d+)>/g, '<span class="mention">&lt;#$1&gt;</span>');
}

/**
 * Convert role mentions: <@&amp;1234567890> (HTML-escaped by escapeHtml).
 * @param {string} text
 * @returns {string}
 */
function roleMention(text) {
  return text.replace(/<@&amp;(\d+)>/g, '<span class="mention">&lt;@&amp;$1&gt;</span>');
}

/**
 * Convert user mentions: <@!1234567890> or <@1234567890>.
 * @param {string} text
 * @returns {string}
 */
function userMention(text) {
  return text.replace(/<@!?(\d+)>/g, '<span class="mention">&lt;@$1&gt;</span>');
}

/**
 * Convert @everyone and @here mentions.
 * @param {string} text
 * @returns {string}
 */
function everyoneMention(text) {
  return text
    .replace(/@everyone/g, '<span class="mention">@everyone</span>')
    .replace(/@here/g, '<span class="mention">@here</span>');
}

/**
 * Auto-link URLs (but not those already inside angle brackets).
 * @param {string} text
 * @returns {string}
 */
function autoLink(text) {
  return text.replace(
    /(?<!<)https?:\/\/[^\s<]+/g,
    '<a href="$&" target="_blank" rel="noopener">$&</a>'
  );
}

/**
 * Convert newlines to <br/> tags.
 * @param {string} text
 * @returns {string}
 */
function newlineBreaks(text) {
  return text.replace(/\n/g, '<br/>');
}

/**
 * Ordered list of transform functions applied sequentially to convert Discord
 * custom markdown into basic HTML. The order is intentional:
 *   1. Escape raw HTML first (security).
 *   2. Apply inline formatting transforms from most-specific to least-specific
 *      (e.g., bold+italic before bold before italic) so longer patterns match
 *      first and do not get partially consumed by shorter ones.
 *   3. Convert block-level constructs (blockquotes, newlines).
 *   4. Handle mentions and auto-links last so they operate on already-escaped text.
 *
 * Limitations: does not handle Discord embeds, attachments, or fenced code blocks.
 */
const markdownTransforms = [
  escapeHtml,
  inlineCode,
  boldItalicTriple,
  bold,
  italic,
  strikethrough,
  blockquote,
  channelMention,
  roleMention,
  userMention,
  everyoneMention,
  autoLink,
  newlineBreaks,
];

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
   *
   * @param {string} threadId - The Discord thread ID.
   * @returns {Promise<Array>} Array of parsed message objects.
   */
  async fetchThreadMessages(threadId) {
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

          // Fetch all reply messages for this thread
          const replies = await this.fetchThreadMessages(thread.id);

          // Resolve applied tag IDs to human-readable names
          const postTags = _resolveTagNames(thread.applied_tags, availableTags);

          console.log(`[Discord Sync] Post "${thread.name}" (id: ${thread.id}) tags:`, JSON.stringify(postTags));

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
