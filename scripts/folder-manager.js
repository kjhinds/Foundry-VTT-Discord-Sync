/**
 * Folder Manager – handles all Foundry folder creation and lookup
 * for Discord tag-based organization.
 */

const DISCORD_SYNC_FLAG_KEY = "discordSync";
const MODULE_ID = "foundry-vtt-discord-sync";

/**
 * Default ownership level for all Discord-synced journal entries and folders.
 * OBSERVER (1) makes them visible to all players.
 */
const DEFAULT_OWNERSHIP = CONST.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 1;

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
export function sanitizeFolderName(tagName) {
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
export async function getOrCreateRootFolder() {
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
      defaultPermission: DEFAULT_OWNERSHIP,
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
 * @param {string|null} parentId   - ID of the parent folder (null for root level).
 * @param {string} folderName - Name to search for.
 * @returns {Folder|undefined}
 */
export function findFolderByName(parentId, folderName) {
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
 * @returns {Promise<Folder|null>} The found or created folder, or null on failure.
 */
export async function getOrCreateTagFolder(folderName) {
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
    defaultPermission: DEFAULT_OWNERSHIP,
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
