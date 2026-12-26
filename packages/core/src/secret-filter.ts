/** v2.4.0: refuses text that looks like a credential before it is stored in memory, the backlog or the index. */

const PATTERNS: { name: string; re: RegExp }[] = [
  { name: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "Sektor token", re: /\bsk_live_[\w-]{20,}/ },
  { name: "API key", re: /\b(?:sk|rk|pk)-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{20,}/ },
  { name: "GitHub token", re: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/ },
  { name: "AWS key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: "JWT", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { name: "bearer credential", re: /\b(?:authorization|bearer)\s*[:=]?\s*(?:bearer\s+)?[A-Za-z0-9._~+/-]{24,}=*/i },
  { name: "password", re: /\b(?:password|passwd|pwd|secret|api[_-]?key)\s*[:=]\s*\S{6,}/i },
];

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

function entropy(word: string): number {
  const counts = new Map<string, number>();
  for (const ch of word) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) { const p = n / word.length; bits -= p * Math.log2(p); }
  return bits;
}

/** Returns what kind of secret the text seems to hold, or null when it looks safe. */
export function findSecret(text: string): string | null {
  for (const { name, re } of PATTERNS) if (re.test(text)) return name;
  for (const match of text.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
    const digits = match[0].replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return "card number";
  }
  // Long random-looking words (mixed classes, high entropy) are almost always keys.
  for (const word of text.split(/[\s"'`,;()<>[\]{}]+/)) {
    if (word.length < 32 || /^https?:/i.test(word) || /^[a-f0-9]+$/i.test(word)) continue;
    const classes = [/[a-z]/, /[A-Z]/, /\d/].filter((re) => re.test(word)).length;
    if (classes >= 3 && entropy(word) > 4.2) return "random-looking key";
  }
  return null;
}

/** Replaces credential-looking spans with a marker, for evidence such as console errors that is kept but never trusted. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const { re } of PATTERNS) out = out.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`), "[redacted]");
  return out;
}
