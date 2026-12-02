// Revision bookkeeping that lets two copies of a journal be compared. It lives inside
// each entry's encrypted payload.
import { createHash, randomBytes } from 'node:crypto';

export const HISTORY_LIMIT = 50;

export function newRevision() {
  return randomBytes(16).toString('hex');
}

// What a person wrote; position and timestamps are deliberately left out.
export function contentOf(entry) {
  return JSON.stringify([
    entry.date, entry.time ?? '', entry.text, entry.emotions, entry.location,
  ]);
}

// Entries saved before revisions existed are identified by their content.
export function versionOf(entry) {
  return entry.rev ?? `c:${createHash('sha256').update(contentOf(entry)).digest('hex')}`;
}

export function mergedHistory(current, ...versions) {
  return [...new Set(versions.flat())].filter((version) => version !== current).slice(0, HISTORY_LIMIT);
}
