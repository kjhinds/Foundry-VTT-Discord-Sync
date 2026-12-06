/**
 * Markdown → HTML transform pipeline for Discord custom markdown.
 * Extracted from discord-api-client.js as part of the Phase 2 refactoring.
 */

// ---------------------------------------------------------------------------
// Transform functions (ordered by specificity)
// ---------------------------------------------------------------------------

/**
 * Escape HTML entities to prevent XSS from raw HTML in messages.
 * @param {string} text
 * @returns {string}
 */
export function escapeHtml(text) {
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
export function inlineCode(text) {
  return text.replace(/`([^`]+)`/g, '<code>$1</code>');
}

/**
 * Convert bold + italic: ***text*** or ___text___.
 * @param {string} text
 * @returns {string}
 */
export function boldItalicTriple(text) {
  return text
    .replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/___([^_]+)___/g, '<strong><em>$1</em></strong>');
}

/**
 * Convert bold: **text** or __text__.
 * @param {string} text
 * @returns {string}
 */
export function bold(text) {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>');
}

/**
 * Convert italic: *text* or _text_ (underscore must not touch word chars).
 * @param {string} text
 * @returns {string}
 */
export function italic(text) {
  return text
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/(?<!\w)_([^_]+)_(?!\w)/g, '<em>$1</em>');
}

/**
 * Convert strikethrough: ~~text~~.
 * @param {string} text
 * @returns {string}
 */
export function strikethrough(text) {
  return text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
}

/**
 * Convert blockquotes: > text → <blockquote>text</blockquote>.
 * Note: called after escapeHtml, so &gt; is already escaped.
 * @param {string} text
 * @returns {string}
 */
export function blockquote(text) {
  return text.replace(/^&gt;\s?(.+)$/gm, '<blockquote>$1</blockquote>');
}

/**
 * Convert channel mentions: <#1234567890>.
 * @param {string} text
 * @returns {string}
 */
export function channelMention(text) {
  return text.replace(/<#(\d+)>/g, '<span class="mention">&lt;#$1&gt;</span>');
}

/**
 * Convert role mentions: <@&amp;1234567890> (HTML-escaped by escapeHtml).
 * Called after escapeHtml, so & is already &amp;.
 * @param {string} text
 * @returns {string}
 */
export function roleMention(text) {
  return text.replace(/<@&amp;(\d+)>/g, '<span class="mention">&lt;@&amp;$1&gt;</span>');
}

/**
 * Convert user mentions: <@!1234567890> or <@1234567890>.
 * @param {string} text
 * @returns {string}
 */
export function userMention(text) {
  return text.replace(/<@!?(\d+)>/g, '<span class="mention">&lt;@$1&gt;</span>');
}

/**
 * Convert @everyone and @here mentions.
 * @param {string} text
 * @returns {string}
 */
export function everyoneMention(text) {
  return text
    .replace(/@everyone/g, '<span class="mention">@everyone</span>')
    .replace(/@here/g, '<span class="mention">@here</span>');
}

/**
 * Auto-link URLs (but not those already inside angle brackets).
 * @param {string} text
 * @returns {string}
 */
export function autoLink(text) {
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
export function newlineBreaks(text) {
  return text.replace(/\n/g, '<br/>');
}

// ---------------------------------------------------------------------------
// Ordered transform array
// ---------------------------------------------------------------------------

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
export const markdownTransforms = [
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
