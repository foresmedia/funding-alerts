// Shared handling of untrusted text (company, investor and publisher names, API messages) and of
// amounts. Every output format starts from clean(); each format then escapes its own syntax.

// Bidirectional controls, removed from every output. Zero-width characters are removed from log
// text only (a name can need U+200C or U+200D); in the log they could split a secret the runner
// would otherwise mask.
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const ZERO_WIDTH = /[\u200b-\u200d\u2060\ufeff]/g;
// Control characters (\r, \n, tabs …) and Unicode line separators.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

function oneLine(value) {
  return String(value ?? '').replace(BIDI, '').replace(CONTROL, ' ').replace(/\s{2,}/g, ' ').trim();
}

const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

// One line of plain text for a message: control characters and line separators become a space,
// bidirectional overrides are removed, runs of spaces collapse, and web addresses and domain names
// ("evil.example", "www.", "://") are broken with a zero-width space so no client turns a name into
// a link.
export function clean(value, max = 300) {
  const s = oneLine(value)
    .replace(/:\/\//g, ':/\u200b/')
    .replace(/\bwww\./gi, (m) => `${m.slice(0, 3)}\u200b.`)
    .replace(/(?<=[a-z0-9-])\.(?=[a-z]{2,})/gi, '.\u200b');
  return cut(s, max);
}

// One line of text for the Actions log (API error messages, warnings, webhook answers): control
// characters, line separators, bidirectional and zero-width characters removed, and no workflow
// command at the start. Links are left as they are, so a URL in an API message can be followed and
// a secret the runner masks is printed exactly as it masks it.
export function logText(value, max = 300) {
  return logSafe(cut(oneLine(String(value ?? '').replace(ZERO_WIDTH, '')), max));
}

// A line printed to the Actions log must not start with "::" or "##[", which the runner reads as
// a workflow command.
export function logSafe(text) {
  return String(text)
    .replace(/^(\s*):(?=:)/gm, '$1:\u200b')
    .replace(/^(\s*)#(?=#\[)/gm, '$1#\u200b');
}

// A workflow command written on purpose: "::warning::text" or "::error::text". The text is kept on
// one line and "%" is encoded, as the runner expects.
export function annotation(kind, text) {
  const data = String(text).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/%/g, '%25');
  return `::${kind}::${data}`;
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// $30K, $11.6M, $1.5B; "EUR 10.0M" for other currencies.
export function money(amount, currency = 'USD') {
  const units = [[1e9, 'B', 1, 2], [1e6, 'M', 1, 1], [1e3, 'K', 0, 1], [1, '', 0, 0]];
  const abs = Math.abs(amount);
  let i = units.findIndex(([size]) => abs >= size);
  if (i < 0) i = units.length - 1;
  // 999,600 would round to "1,000K": move up one unit when rounding reaches 1,000.
  if (i > 0 && Number((abs / units[i][0]).toFixed(units[i][3])) >= 1000) i -= 1;
  const [size, unit, minDigits, maxDigits] = units[i];
  const n = (amount / size).toLocaleString('en-US', { minimumFractionDigits: minDigits, maximumFractionDigits: maxDigits });
  return currency && currency !== 'USD' ? `${currency} ${n}${unit}` : `$${n}${unit}`;
}
