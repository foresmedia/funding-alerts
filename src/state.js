// The state file records which rounds were already handled, so no round is posted twice.
// seen: round id → date it was handled. keys: hash of "company|amountUSD" → date, to skip a
// second row for the same round from another outlet. quotaNotice: the month (YYYY-MM) of the last
// "no records left" notice, so it is posted once a month. The file holds record ids and hashes
// only, no company names or amounts. Entries older than the retention window are dropped.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';

export const STATE_VERSION = 1;

export function emptyState() {
  return { version: STATE_VERSION, lastRun: null, seen: {}, keys: {}, quotaNotice: null };
}

export async function loadState(path) {
  try {
    const raw = JSON.parse(await readFile(path, 'utf8'));
    return { ...emptyState(), ...raw, seen: raw.seen || {}, keys: raw.keys || {} };
  } catch (e) {
    if (e.code === 'ENOENT') return emptyState();
    throw new Error(`cannot read state file ${path}: ${e.message}`);
  }
}

export async function saveState(path, state) {
  await mkdir(dirname(path), { recursive: true });
  const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  const out = { version: STATE_VERSION, lastRun: state.lastRun, seen: sorted(state.seen), keys: sorted(state.keys) };
  if (state.quotaNotice) out.quotaNotice = state.quotaNotice;
  await writeFile(path, JSON.stringify(out, null, 2) + '\n');
}

// Legal-form words removed from the end of a name only ("Acme Robotics GmbH" = "Acme Robotics"),
// one at a time ("Foo Pvt. Ltd." = "Foo"), and never when nothing would be left ("Co").
const SUFFIX = /^(.+?)[\s,.&]+(?:inc|ltd|llc|llp|gmbh|ag|sa|sas|sarl|srl|bv|nv|plc|pvt|private|limited|corp|corporation|co|kg|oy|ab|kk)\.?$/u;

// Lower case, accents removed, bracketed text removed, legal suffixes removed from the end, then
// letters and digits of any script only. May be empty (a name of punctuation only).
export function normaliseName(name) {
  let s = String(name ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    // Dotted abbreviations as one word, so "S.A." and "N.V." are legal forms like "SA" and "NV".
    .replace(/(?<![\p{L}\p{N}])((?:\p{L}\.){2,})/gu, (m) => m.replace(/\./g, ''))
    .replace(/\s+/g, ' ')
    .trim();
  for (let m = SUFFIX.exec(s); m; m = SUFFIX.exec(s)) s = m[1].trim();
  return s.replace(/[^\p{L}\p{N}]+/gu, '');
}

// Key for "the same round": FundingData's company id when the record has one, else the
// normalised name; with the USD amount. No key without an amount or without a usable name.
export function dupKey(row) {
  if (!(Number.isFinite(row.amountUSD) && row.amountUSD > 0)) return null;
  let who = null;
  if (row.companyId !== undefined && row.companyId !== null && String(row.companyId) !== '') who = `id:${row.companyId}`;
  else {
    const name = normaliseName(row.company);
    if (name) who = `name:${name}`;
  }
  if (!who) return null;
  return createHash('sha256').update(`${who}|${Math.round(row.amountUSD)}`).digest('hex').slice(0, 16);
}

// Splits fetched rows into new ones (to post) and ones already handled.
export function selectNew(rows, state) {
  const fresh = [];
  const runKeys = new Set();
  for (const row of rows) {
    if (state.seen[row.id]) continue;
    const key = dupKey(row);
    if (key && (state.keys[key] || runKeys.has(key))) continue;
    if (key) runKeys.add(key);
    fresh.push(row);
  }
  return fresh;
}

export function markHandled(state, rows, today) {
  for (const row of rows) {
    state.seen[row.id] = state.seen[row.id] || today;
    const key = dupKey(row);
    if (key) state.keys[key] = state.keys[key] || today;
  }
}

export function prune(state, today, retentionDays) {
  const cutoff = new Date(Date.parse(today) - retentionDays * 86400000).toISOString().slice(0, 10);
  for (const map of [state.seen, state.keys]) {
    for (const [k, d] of Object.entries(map)) if (d < cutoff) delete map[k];
  }
}
