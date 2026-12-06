/**
 * Journal Manager – handles all Foundry journal entry creation and updates
 * for synced Discord posts.
 */

const DISCORD_SYNC_FLAG_KEY = "discordSync";
const MODULE_ID = "foundry-vtt-discord-sync";

// ---------------------------------------------------------------------------
// Folder color palette — 12 standard colors used for tag folder theming.
// Each entry is a hex string; the same tag always receives the same color.
// ---------------------------------------------------------------------------

const FOLDER_COLOR_PALETTE = [
  "#e74c3c", // red
  "#e67e22", // orange
  "#f1c40f", // yellow
  "#2ecc71", // green
  "#1abc9c", // teal
  "#3498db", // blue
  "#9b59b6", // purple
  "#e91e63", // pink
  "#607d8b", // blue grey
  "#795548", // brown
  "#673ab7", // deep purple
  "#ff4081"  // vivid pink
];

/**
 * Resolve a tag name to its assigned folder color.
 * Checks the existing folder's flags first; if no color is stored, picks one
 * from the palette using a simple hash of the tag name so the same tag always
 * gets the same color deterministically.
 *
 * @param {Folder} folder - The Foundry folder document.
 * @returns {string|null} Hex color string or null.
 */
function getFolderColor(folder) {
  // Return an already-assigned color from flags if present.
  const stored = folder.flags?.[DISCORD_SYNC_FLAG_KEY]?.folderColor;
  if (stored && typeof stored === "string") return stored;

  // Deterministic hash-based selection so the same tag always gets the same color.
  const name = folder.name || "";
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
  }
  return FOLDER_COLOR_PALETTE[Math.abs(hash) % FOLDER_COLOR_PALETTE.length];
}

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
 * Resolve or create the configured root folder used to nest all tag folders.
 * Returns null when no root folder name is configured (legacy behaviour:
 * tag folders live at the Foundry root level).
 *
 * @returns {Promise<Folder|null>} The root folder, or null.
 */
async function getOrCreateRootFolder() {
  const rootName = game.settings?.get(MODULE_ID, "rootFolderName");
  if (!rootName || String(rootName).trim() === "") return null;

  const safeName = sanitizeFolderName(rootName);

  // Check for an existing root folder.
  const existing = game.folders?.contents.find(
    f => f.type === CONST.FOLDER_DOCUMENT_TYPES[5] && f.name === safeName
  );
  if (existing) {
    console.log(`[Discord Sync] Using existing root folder: "${safeName}"`);
    return existing;
  }

  // Create the root folder at the top level.
  try {
    const created = await Folder.create({
      name: safeName,
      type: CONST.FOLDER_DOCUMENT_TYPES[5],
      flags: {
        [DISCORD_SYNC_FLAG_KEY]: { isRootFolder: true }
      }
    });
    console.log(`[Discord Sync] Created root folder: "${safeName}"`);
    return created;
  } catch (err) {
    console.warn(`[Discord Sync] Failed to create root folder "${safeName}":`, err.message);
    return null;
  }
}

/**
 * Find an existing folder by name among the children of a given parent.
 * Traverses the full folder hierarchy since game.folders.contents does not
 * guarantee inclusion of deeply nested folders.
 *
 * @param {string} parentId   - ID of the parent folder (null for root level).
 * @param {string} folderName - Name to search for.
 * @returns {Folder|undefined}
 */
function findFolderByName(parentId, folderName) {
  const allFolders = game.folders?.contents ?? Folder.collection?.contents ?? [];
  // Build a lookup: parentId -> [children]
  const childrenMap = new Map();
  for (const f of allFolders) {
    if (f.type !== CONST.FOLDER_DOCUMENT_TYPES[5]) continue;
    const key = f.parent ?? null;
    if (!childrenMap.has(key)) childrenMap.set(key, []);
    childrenMap.get(key).push(f);
  }

  /** @type {Folder|undefined} */
  let result;
  /**
   * DFS traversal starting from `parentId`.
   * @param {string|null} pid
   */
  function search(pid) {
    const kids = childrenMap.get(pid) ?? [];
    for (const child of kids) {
      if (child.name === folderName) { result = child; return; }
      search(child.id);
      if (result) return;
    }
  }
  search(parentId);
  return result;
}

/**
 * Find or create a journal folder by name under the configured root folder.
 * When no root folder is configured, falls back to the existing behaviour of
 * creating/finding folders at the Foundry root level.
 * Assigns a deterministic color from a 12-color palette on first creation,
 * then persists it via flags so the same tag always gets the same color.
 *
 * @param {string} folderName - Desired folder name.
 * @returns {Promise<Folder>} The found or created folder.
 */
async function getOrCreateTagFolder(folderName) {
  const safeName = sanitizeFolderName(folderName);

  // Try to find an existing tag folder under the root first.
  const rootFolder = await getOrCreateRootFolder();

  let existing;
  if (rootFolder) {
    // Search among children of the root folder via DFS traversal.
    existing = findFolderByName(rootFolder.id, safeName);
  }

  if (!existing) {
    // Fallback: search at root level (legacy folders or no root configured).
    existing = findFolderByName(null, safeName);
  }

  if (existing) {
    console.log(`[Discord Sync] Using existing tag folder: "${safeName}"`);

    // Assign a color to folders created before this feature existed.
    const hasColor = !!(existing.flags?.[DISCORD_SYNC_FLAG_KEY]?.folderColor);
    if (!hasColor) {
      const color = getFolderColor(existing);
      await existing.update({
        [`flags.${DISCORD_SYNC_FLAG_KEY}.folderColor`]: color,
        [`color`]: color
      });
      console.log(`[Discord Sync] Assigned color "${color}" to tag folder: "${safeName}"`);
    }
    return existing;
  }

  // Determine the color for this new folder (deterministic from name).
  const tempFolder = { name: safeName };
  const color = getFolderColor(tempFolder);

  // Build creation data — include parent if we have a root folder.
  const createData = {
    name: safeName,
    type: CONST.FOLDER_DOCUMENT_TYPES[5],
    color: color,
    flags: {
      [DISCORD_SYNC_FLAG_KEY]: {
        folderColor: color
      }
    }
  };

  if (rootFolder) {
    createData.folder = rootFolder.id;
  }

  // Create the folder with its assigned color.
  try {
    const created = await Folder.create(createData);
    console.log(`[Discord Sync] Created tag folder "${safeName}" with color "${color}"${rootFolder ? ` under "${rootFolder.name}"` : ""}`);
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
      await existingEntry.update({ folder: newTargetFolder });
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

export { createOrUpdateJournalEntry, hasRenderableContent };
