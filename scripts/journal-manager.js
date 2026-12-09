/**
 * Journal Manager – handles all Foundry journal entry creation and updates
 * for synced Discord posts.
 */

import { escapeHtml } from "./markdown-converter.js";
import { getOrCreateTagFolder } from "./folder-manager.js";

const DISCORD_SYNC_FLAG_KEY = "discordSync";
const MODULE_ID = "foundry-vtt-discord-sync";

/**
 * Default ownership level for all Discord-synced journal entries and folders.
 * OBSERVER (1) makes them visible to all players.
 */
const DEFAULT_OWNERSHIP = CONST.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 1;

// ---------------------------------------------------------------------------
// Utility functions
// ---------------------------------------------------------------------------

/**
 * Check whether a string of content has any visible (renderable) text
 * after stripping HTML tags and whitespace-only fragments.
 *
 * @param {string|undefined|null} content - Raw content string.
 * @returns {boolean}
 */
export function hasRenderableContent(content) {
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
 * Find an existing journal entry that was created by a Discord sync,
 * identified by the postId stored in flags.
 *
 * @param {string} postId - The Discord post/thread ID.
 * @returns {JournalEntry|undefined}
 */
function findExistingEntry(postId) {
  return game.journal?.contents.find(
    entry => entry.flags?.[DISCORD_SYNC_FLAG_KEY]?.postId === postId
  );
}

/**
 * Build the page data object used by both create and update paths.
 *
 * @param {object} message - Parsed message/post object.
 * @param {number} sort    - Sort order within the journal entry.
 * @returns {object} Page creation data.
 */
function makePageData(message, title, sort) {
  const authorName = message.author?.name || "Unknown";

  return {
    name: authorName,
    type: "text",
    sort,
    text: {
      content: message.content,
      format: CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML
    },
    img: message.author?.avatar || "icons/svg/mystery-man.svg",
    flags: {
      [DISCORD_SYNC_FLAG_KEY]: {
        messageId: message.id,
        author: authorName,
        timestamp: message.timestamp,
        editedAt: message.editedAt ?? null,
        isReply: message.isReply
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Main journal entry sync
// ---------------------------------------------------------------------------

/**
 * Create or update a Foundry journal entry for a Discord post.
 *
 * - New posts create a multi-page journal entry (OP + comments as pages).
 * - Existing entries are updated in-place; user-created pages are preserved.
 *
 * @param {object} postData - Parsed post object from the Discord API client.
 * @returns {Promise<JournalEntry>} The created or updated journal entry.
 */
async function createOrUpdateJournalEntry(postData) {
  try {
    const {
      id,
      title,
      content,
      author,
      timestamp,
      editedAt,
      comments = [],
      tags = []
    } = postData;

    console.log(`[Discord Sync] Processing post "${title}" — tags:`, JSON.stringify(tags));

    const existingEntry = findExistingEntry(id);

    const entryFlags = {
      postId: id,
      author: author.name,
      timestamp,
      lastUpdated: Date.now(),
      source: "discord"
    };

    // Build ordered message list: OP first (if it has content), then comments.
    const messages = [];

    if (hasRenderableContent(content)) {
      messages.push({
        id,
        content,
        author,
        timestamp,
        editedAt,
        isReply: false
      });
    }

    const orderedComments = [...comments].sort((a, b) =>
      a.timestamp - b.timestamp || String(a.id).localeCompare(String(b.id))
    );

    for (const comment of orderedComments) {
      // The thread starter may also be returned by the thread messages API.
      if (String(comment.id) === String(id)) continue;
      if (!hasRenderableContent(comment.content)) continue;

      messages.push({
        ...comment,
        id: String(comment.id),
        isReply: true
      });
    }

    // --- New entry path ---
    if (!existingEntry) {
      // Determine which folder(s) to place the entry in based on tags.
      let targetFolder = null;

      if (tags && tags.length > 0) {
        // Create a tag folder for each tag and collect folder IDs.
        const tagFolders = [];
        for (const tagName of tags) {
          const folder = await getOrCreateTagFolder(tagName);
          if (folder) tagFolders.push(folder.id);
        }

        if (tagFolders.length > 0) {
          // Place the entry in the first tag folder.
          targetFolder = tagFolders[0];
          console.log(`[Discord Sync] Placing post "${title}" in tag folder: ${tags[0]}`);
        }
      }

      const entryData = {
        name: title,
        folder: targetFolder,
        defaultPermission: DEFAULT_OWNERSHIP,
        flags: {
          [DISCORD_SYNC_FLAG_KEY]: entryFlags
        },
        pages: messages.map((message, index) => makePageData(message, title, index))
      };

      console.log("Creating new Discord post:", title);
      const created = await JournalEntry.create(entryData);

      // Default to multiple-page view (see: https://github.com/foundryvtt/foundryvtt/issues/14758)
      await created.setFlag("core", "viewMode", 2);
      console.log(`[Discord Sync] Set "${title}" to multiple-page view`);

      return created;
    }

    // --- Existing entry update path ---

    console.log("Updating existing Discord post:", title);

    // Update only entry-level metadata; never send a pages array here, which
    // would replace user-created pages.
    await existingEntry.update({
      name: title,
      defaultPermission: DEFAULT_OWNERSHIP,
      [`flags.${DISCORD_SYNC_FLAG_KEY}.author`]: author.name,
      [`flags.${DISCORD_SYNC_FLAG_KEY}.timestamp`]: timestamp,
      "flags.discordSync.lastUpdated": entryFlags.lastUpdated,
      "flags.discordSync.source": "discord"
    });

    // Determine the new target folder based on current tags and move if changed.
    let newTargetFolder = null;

    if (tags && tags.length > 0) {
      const firstTagFolder = await getOrCreateTagFolder(tags[0]);
      if (firstTagFolder) newTargetFolder = firstTagFolder.id;
    }

    const currentFolderId = existingEntry.folder ?? null;
    if (currentFolderId !== newTargetFolder) {
      console.log(
        `[Discord Sync] Moving post "${title}" from folder "${currentFolderId || 'root'}" to target folder "${newTargetFolder || 'root'}"`
      );
      await existingEntry.update({ folder: newTargetFolder, defaultPermission: DEFAULT_OWNERSHIP });
    }

    // Index existing pages by their discordSync.messageId for efficient lookup.
    const pagesByMessageId = new Map();
    const duplicatePageIds = [];
    let mainPage = null;

    for (const page of existingEntry.pages.contents) {
      const flags = page.flags?.[DISCORD_SYNC_FLAG_KEY];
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

    // Clean up duplicates so they don't clutter the entry.
    if (duplicatePageIds.length > 0) {
      await existingEntry.deleteEmbeddedDocuments("JournalEntryPage", duplicatePageIds);
    }

    const pagesToCreate = [];

    for (const [index, message] of messages.entries()) {
      const pageData = makePageData(message, title, index);
      const existingPage = message.isReply
        ? pagesByMessageId.get(String(message.id))
        : mainPage;

      if (!existingPage) {
        pagesToCreate.push(pageData);
        continue;
      }

      // Only update if something actually changed.
      const oldFlags = existingPage.flags?.[DISCORD_SYNC_FLAG_KEY] ?? {};
      const newFlags = pageData.flags[DISCORD_SYNC_FLAG_KEY];
      const contentChanged = existingPage.text?.content !== pageData.text.content;
      const editTimestampChanged = (oldFlags.editedAt ?? null) !== newFlags.editedAt;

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
          [`flags.${DISCORD_SYNC_FLAG_KEY}.messageId`]: newFlags.messageId,
          [`flags.${DISCORD_SYNC_FLAG_KEY}.author`]: newFlags.author,
          [`flags.${DISCORD_SYNC_FLAG_KEY}.timestamp`]: newFlags.timestamp,
          [`flags.${DISCORD_SYNC_FLAG_KEY}.editedAt`]: newFlags.editedAt,
          [`flags.${DISCORD_SYNC_FLAG_KEY}.isReply`]: newFlags.isReply
        });
      }
    }

    if (pagesToCreate.length > 0) {
      await existingEntry.createEmbeddedDocuments("JournalEntryPage", pagesToCreate);
    }

    // Ensure legacy entries also default to multiple-page view.
    const currentViewMode = existingEntry.getFlag("core", "viewMode");
    if (currentViewMode !== 2) {
      await existingEntry.setFlag("core", "viewMode", 2);
      console.log(`[Discord Sync] Set "${title}" to multiple-page view`);
    }

    return existingEntry;
  } catch (error) {
    console.error("Error creating/updating journal entry:", error);
    ui.notifications.error(
      `Failed to sync post "${title}": ${error.message}`
    );
    throw error;
  }
}

export { createOrUpdateJournalEntry };
