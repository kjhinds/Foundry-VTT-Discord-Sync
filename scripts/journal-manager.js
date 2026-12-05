/**
 * Journal Manager – handles all Foundry journal entry creation and updates
 * for synced Discord posts. Extracted from initialize.js.
 */

const DISCORD_SYNC_FLAG_KEY = "discordSync";

// ---------------------------------------------------------------------------
// Tag folder helpers
// ---------------------------------------------------------------------------

/**
 * Sanitize a tag name for use as a Foundry folder name.
 * Replaces characters that might cause issues with underscores.
 * @param {string} tagName - Raw tag name from Discord.
 * @returns {string} Sanitized folder name.
 */
function sanitizeFolderName(tagName) {
  return String(tagName || "Uncategorized")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
    .replace(/_+/g, "_")
    .trim()
    .slice(0, 100);
}

/**
 * Find or create a journal folder by name under the root.
 * Returns the existing or newly created Folder document.
 * @param {string} folderName - Desired folder name.
 * @returns {Promise<Folder>} The found or created folder.
 */
async function getOrCreateTagFolder(folderName) {
  const safeName = sanitizeFolderName(folderName);

  // Check if a folder with this exact name already exists at root level
  const existing = game.folders?.contents.find(
    f => f.type === CONST.FOLDER_DOCUMENT_TYPES[5] && f.name === safeName
  );
  if (existing) {
    console.log(`[Discord Sync] Using existing tag folder: "${safeName}"`);
    return existing;
  }

  // Create the folder
  try {
    const created = await Folder.create({
      name: safeName,
      type: CONST.FOLDER_DOCUMENT_TYPES[5]
    });
    console.log(`[Discord Sync] Created tag folder: "${safeName}"`);
    return created;
  } catch (err) {
    console.warn(`[Discord Sync] Failed to create tag folder "${safeName}":`, err.message);
    return null;
  }
}

/**
 * Check whether a string of content has any visible (renderable) text
 * after stripping HTML tags and whitespace-only fragments.
 *
 * @param {string|undefined|null} content - Raw content string.
 * @returns {boolean}
 */
function hasRenderableContent(content) {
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
    name: message.isReply ? `${authorName} — Comment` : title,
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
        flags: {
          [DISCORD_SYNC_FLAG_KEY]: entryFlags
        },
        pages: messages.map((message, index) => makePageData(message, title, index))
      };

      console.log("Creating new Discord post:", title);
      return await JournalEntry.create(entryData);
    }

    // --- Existing entry update path ---

    console.log("Updating existing Discord post:", title);

    // Update only entry-level metadata; never send a pages array here, which
    // would replace user-created pages.
    await existingEntry.update({
      name: title,
      [`flags.${DISCORD_SYNC_FLAG_KEY}.author`]: author.name,
      [`flags.${DISCORD_SYNC_FLAG_KEY}.timestamp`]: timestamp,
      "flags.discordSync.lastUpdated": entryFlags.lastUpdated,
      "flags.discordSync.source": "discord"
    });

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

    return existingEntry;
  } catch (error) {
    console.error("Error creating/updating journal entry:", error);
    ui.notifications.error(
      `Failed to sync post "${postData.title}": ${error.message}`
    );
    throw error;
  }
}

export { createOrUpdateJournalEntry, hasRenderableContent };
