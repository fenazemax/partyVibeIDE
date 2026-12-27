const MASK = '[REDACTED_SECRET]';

// Match the suffix, not just a whole identifier (DB_PASSWORD, clientSecret, etc.).
// A separator is required: "token count" and "password reset" are ordinary prose.
const ASSIGNMENT = /(?:password|passwd|passphrase|pwd|secret|token|(?:api|private|secret)[_ -]?key|access[_ -]?key(?:[_ -]?id)?|authorization)["'`]?\s*[:=]/i;
const TOKENS = [
  'sk-', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_',
  'xoxb-', 'xoxa-', 'xoxp-', 'xoxr-', 'xoxs-', 'akia', 'aiza',
];
const PEM = ['', 'rsa ', 'ec ', 'dsa ', 'ecdsa ', 'ed25519 ', 'openssh ', 'encrypted ', 'ssh2 encrypted ', 'pgp ']
  .map(type => `-----begin ${type}private key`);
const CREDENTIAL = new RegExp(`\\b(?:${TOKENS.join('|')}|bearer\\s)|${PEM.join('|')}`, 'i');

export function sensitivePrompt(text: string): boolean {
  return ASSIGNMENT.test(text) || CREDENTIAL.test(text);
}

// Only these incomplete prefixes need to be withheld. Once recognized, discard
// the body as it arrives, even if the token or private key spans many deltas.
const prefixes = new Set<string>();
for (const opener of [...TOKENS, 'bearer ', ...PEM]) {
  for (let i = 1; i < opener.length; i++) prefixes.add(opener.slice(0, i));
}

export class StreamRedactor {
  private pending = '';
  private context = '';
  private mode: 'text' | 'value' | 'scheme' | 'unquoted' | 'quoted' | 'token' | 'pem' = 'text';
  private quote = '';
  private escaped = false;

  push(delta: string, done = false): string {
    let out = '';
    for (const ch of delta) {
      if (this.mode === 'pem') {
        this.context = (this.context + ch).slice(-64);
        if (ch === '-' && /-----END [\w -]*PRIVATE KEY(?: BLOCK)?-----$/i.test(this.context)) {
          this.mode = 'text';
          this.context = '';
        }
        continue;
      }
      if (this.quote) {
        if (this.escaped) this.escaped = false;
        else if (ch === '\\') this.escaped = true;
        else if (ch === this.quote) {
          if (this.mode === 'quoted') out += ch;
          this.quote = '';
          this.mode = 'text';
        }
        continue;
      }
      if (this.mode === 'value' || this.mode === 'scheme') {
        // An authorization scheme and its argument share one replacement.
        const marked = this.mode === 'scheme';
        if (/\s/.test(ch)) {
          if (!marked) out += ch;
          continue;
        }
        if (/["'`]/.test(ch)) {
          if (!marked) {
            out += ch + MASK;
            this.mode = 'quoted';
          }
          this.quote = ch;
          continue;
        }
        if (!marked) out += MASK;
        this.mode = 'unquoted';
      }
      if (this.mode === 'unquoted') {
        if (!/[\s,;}]/.test(ch)) {
          // Remember only enough to recognize a scheme or an assigned PEM.
          if (this.context.length < 11) this.context += ch;
          continue;
        }
        if (/\s/.test(ch) && /^-----BEGIN$/i.test(this.context)) {
          this.mode = 'pem';
          this.context = '';
          continue;
        }
        if (/\s/.test(ch) && /^(?:bearer|basic)$/i.test(this.context)) {
          this.mode = 'scheme';
          this.context = '';
          continue;
        }
        this.mode = 'text';
        this.context = '';
      }
      if (this.mode === 'token') {
        if (/[\w.+/~=-]/.test(ch)) continue;
        this.mode = 'text';
      }

      this.pending += ch;
      while (this.pending) {
        if (this.pending.startsWith('-') || !/\w$/.test(this.context)) {
          const candidate = this.pending.toLowerCase().replace(/\s/g, ' ');
          if (prefixes.has(candidate)) break;
          if (CREDENTIAL.test(candidate)) {
            this.mode = candidate === 'bearer ' ? 'scheme' : candidate.startsWith('-') ? 'pem' : 'token';
            out += MASK;
            this.pending = this.context = '';
            break;
          }
        }
        // Assignment keys can stream immediately. Keep only a short lookbehind
        // with collapsed whitespace so even very long gaps before ':'/'=' work.
        const next = this.pending[0];
        this.pending = this.pending.slice(1);
        out += next;
        if (!/\s/.test(next)) this.context = (this.context + next).slice(-32);
        else if (!this.context.endsWith(' ')) this.context += ' ';
        if ((next === ':' || next === '=') && ASSIGNMENT.test(this.context)) {
          this.mode = 'value';
          this.context = '';
        }
      }
    }
    if (done) {
      out += this.pending;
      this.pending = this.context = this.quote = '';
      this.escaped = false;
      this.mode = 'text';
    }
    return out;
  }
}

export function redactAssignments(text: string): string {
  return sensitivePrompt(text) ? new StreamRedactor().push(text, true) : text;
}
