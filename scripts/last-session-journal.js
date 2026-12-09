/**
 * Last Session Journal – generates and updates the "Last Session" journal entry
 * containing auto-generated Session Notes and Open Objectives pages.
 */

import { escapeHtml } from "./markdown-converter.js";
import { hasRenderableContent } from "./journal-manager.js";
import { getOrCreateRootFolder } from "./folder-manager.js";

const DISCORD_SYNC_FLAG_KEY = "discordSync";
const MODULE_ID = "foundry-vtt-discord-sync";

/**
 * Default ownership level for all Discord-synced journal entries and folders.
 * OBSERVER (1) makes them visible to all players.
 */
const DEFAULT_OWNERSHIP = CONST.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 1;

// ---------------------------------------------------------------------------
// Tag helpers
// ---------------------------------------------------------------------------

/**
 * Case-insensitive tag match helper.
 * @param {string[]} tags - Array of tag names from a Discord post.
 * @param {string} tagName - Tag to look for (case-insensitive).
 * @returns {boolean}
 */
export function hasTag(tags, tagName) {
  if (!tags?.length) return false;
  const needle = tagName.toLowerCase();
  return tags.some(t => t.toLowerCase() === needle);
}

/**
 * Extract the date key (YYYY-MM-DD) from a timestamp, ignoring time.
 * @param {number} timestamp - Unix timestamp in milliseconds.
 * @returns {string} Date string "YYYY-MM-DD".
 */
export function getDateKey(timestamp) {
  const d = new Date(timestamp);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// ---------------------------------------------------------------------------
// Page content builders
// ---------------------------------------------------------------------------

/**
 * Build a ProseMirror-compatible HTML block for a single message (post or comment).
 * Includes author heading, timestamp, and content.
 * @param {object} message - Parsed message object.
 * @returns {string} HTML string.
 */
export function buildMessageBlock(message) {
  const authorName = message.author?.name || "Unknown";
  const ts = new Date(message.timestamp).toLocaleString();

  return (
    `<h4>${escapeHtml(authorName)}</h4>` +
    `<p><em>${escapeHtml(ts)}</em></p>` +
    `<p>${message.content}</p>`
  );
}

/**
 * Build the Session Notes page HTML.
 * Includes the most recent Journal-tagged post(s) and same-day comments.
 * @param {object[]} posts - All synced post objects.
 * @returns {string} HTML string for the page content.
 */
export function buildSessionNotesPage(posts) {
  // Filter to Journal-tagged posts only.
  const journalPosts = posts.filter(p => hasTag(p.tags, "Journal"));

  if (journalPosts.length === 0) {
    return `<p><em>No posts tagged with "Journal" found.</em></p>`;
  }

  // Group by date key (ignore time).
  const groups = new Map();
  for (const post of journalPosts) {
    const dk = getDateKey(post.timestamp);
    if (!groups.has(dk)) groups.set(dk, []);
    groups.get(dk).push(post);
  }

  // Sort date keys descending; pick the most recent.
  const sortedKeys = [...groups.keys()].sort((a, b) => b.localeCompare(a));
  const mostRecentDate = sortedKeys[0];
  const topPosts = groups.get(mostRecentDate);

  let html = ``;

  for (const post of topPosts) {

    // Post heading with title and author.
    html += `<h3>${escapeHtml(post.title)} — ${escapeHtml(post.author?.name || "Unknown")}</h3>`;
    html += `<p><em>Posted: ${escapeHtml(new Date(post.timestamp).toLocaleString())}</em></p>`;

    // Post content.
    if (hasRenderableContent(post.content)) {
      html += `<p>${post.content}</p>`;
    }

    // Collect same-day comments.
    const postDateKey = getDateKey(post.timestamp);
    const sameDayComments = (post.comments || []).filter(c => getDateKey(c.timestamp) === postDateKey);

    if (sameDayComments.length > 0) {
      html += `<h5>Comments</h5>`;
      for (const comment of sameDayComments) {
        html += buildMessageBlock(comment);
      }
    }
  }

  return html;
}

/**
 * Build the Open Objectives page HTML.
 * Includes all Objective-tagged posts and their comments.
 * @param {object[]} posts - All synced post objects.
 * @returns {string} HTML string for the page content.
 */
export function buildOpenObjectivesPage(posts) {
  // Filter to Objective-tagged posts only.
  const objectivePosts = posts.filter(p => hasTag(p.tags, "Objective"));

  if (objectivePosts.length === 0) {
    return `<p><em>No active objectives found.</em></p>`;
  }

  let html = ``;

  for (const post of objectivePosts) {
    // Objective heading with title and author.
    html += `<h3>${escapeHtml(post.title)} — ${escapeHtml(post.author?.name || "Unknown")}</h3>`;
    html += `<p><em>Posted: ${escapeHtml(new Date(post.timestamp).toLocaleString())}</em></p>`;

    // Post content.
    if (hasRenderableContent(post.content)) {
      html += `<p>${post.content}</p>`;
    }

    // All comments on the post.
    const orderedComments = [...(post.comments || [])].sort((a, b) =>
      a.timestamp - b.timestamp || String(a.id).localeCompare(String(b.id))
    );

    if (orderedComments.length > 0) {
      html += `<h5>Comments</h5>`;
      for (const comment of orderedComments) {
        html += buildMessageBlock(comment);
      }
    }
    html += `<hr/>`;
  }

  return html;
}

// ---------------------------------------------------------------------------
// Last Session Journal entry updater
// ---------------------------------------------------------------------------

/**
 * Update the "Last Session" journal entry with Session Notes and Open Objectives pages.
 * Called after all regular post syncs complete during a manual or automatic sync.
 * Creates the entry if it doesn't exist, updates in-place otherwise.
 * Places the entry in the configured root folder (or at root level).
 *
 * @param {object[]} posts - All synced post objects from this sync run.
 * @returns {Promise<JournalEntry|null>} The created or updated journal entry, or null if disabled.
 */
export async function updateLastSessionJournal(posts) {
  const journalName = game.settings?.get(MODULE_ID, "lastSessionJournalName");

  // Skip if no name configured (disabled).
  if (!journalName || String(journalName).trim() === "") return null;

  const safeName = String(journalName).trim();

  // Find existing entry by flag.
  let existingEntry = game.journal?.contents.find(
    entry => entry.flags?.[DISCORD_SYNC_FLAG_KEY]?.lastSessionJournal === true
  );

  // Determine target folder (root folder from settings, or null).
  const rootFolder = await getOrCreateRootFolder();

  // Build page content.
  const sessionNotesHtml = buildSessionNotesPage(posts);
  const openObjectivesHtml = buildOpenObjectivesPage(posts);

  const pages = [
    {
      name: "Session Notes",
      type: "text",
      sort: 1,
      text: {
        content: sessionNotesHtml,
        format: CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML
      },
      flags: {
        [DISCORD_SYNC_FLAG_KEY]: { lastSessionJournal: true, pageType: "sessionNotes" }
      }
    },
    {
      name: "Open Objectives",
      type: "text",
      sort: 2,
      text: {
        content: openObjectivesHtml,
        format: CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML
      },
      flags: {
        [DISCORD_SYNC_FLAG_KEY]: { lastSessionJournal: true, pageType: "openObjectives" }
      }
    }
  ];

  const entryData = {
    name: safeName,
    folder: rootFolder?.id ?? null,
    defaultPermission: DEFAULT_OWNERSHIP,
    pages,
    flags: {
      [DISCORD_SYNC_FLAG_KEY]: { lastSessionJournal: true, lastSyncedAt: Date.now() }
    }
  };

  if (!existingEntry) {
    console.log(`[Discord Sync] Creating "Last Session" journal entry: "${safeName}"`);
    const created = await JournalEntry.create(entryData);

    // Default to multiple-page view.
    await created.setFlag("core", "viewMode", 2);
    console.log(`[Discord Sync] Created "Last Session" journal entry.`);
    return created;
  }

  // Update existing entry — replace pages entirely (they are auto-generated).
  console.log(`[Discord Sync] Updating "Last Session" journal entry: "${safeName}"`);

  // Move to correct folder if needed.
  const currentFolderId = existingEntry.folder ?? null;
  const targetFolderId = rootFolder?.id ?? null;
  if (currentFolderId !== targetFolderId) {
    await existingEntry.update({ folder: targetFolderId });
  }

  // Update entry-level metadata.
  await existingEntry.update({
    name: safeName,
    defaultPermission: DEFAULT_OWNERSHIP,
    [`flags.${DISCORD_SYNC_FLAG_KEY}.lastSyncedAt`]: Date.now()
  });

  // Replace pages: delete all lastSessionJournal pages first, then create fresh ones.
  const pagesToDelete = [];
  for (const page of existingEntry.pages.contents) {
    if (page.flags?.[DISCORD_SYNC_FLAG_KEY]?.lastSessionJournal === true) {
      pagesToDelete.push(page.id);
    }
  }

  if (pagesToDelete.length > 0) {
    await existingEntry.deleteEmbeddedDocuments("JournalEntryPage", pagesToDelete);
  }

  await existingEntry.createEmbeddedDocuments("JournalEntryPage", pages);

  // Ensure multiple-page view.
  const currentViewMode = existingEntry.getFlag("core", "viewMode");
  if (currentViewMode !== 2) {
    await existingEntry.setFlag("core", "viewMode", 2);
  }

  console.log(`[Discord Sync] Updated "Last Session" journal entry.`);
  return existingEntry;
}
