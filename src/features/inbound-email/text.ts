/**
 * CAP-14 / EML-03 / EML-04: an inbound email is kept as PLAIN text only and is never drawn as HTML. When the provider gives
 * no text part, the HTML part is turned into text here: script, style and head blocks removed, line-breaking tags become
 * line breaks, every other tag is dropped, a closed list of entities is decoded, and blank runs are folded. Every pattern
 * is linear (no nested quantifiers), and the input is cut to MAX_HTML first.
 */
export const MAX_TEXT = 20_000;
export const MAX_HTML = 500_000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,8});/g, (whole, name: string) => {
    if (name.startsWith("#x") || name.startsWith("#X")) return codePoint(parseInt(name.slice(2), 16), whole);
    if (name.startsWith("#")) return codePoint(parseInt(name.slice(1), 10), whole);
    return Object.hasOwn(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()] : whole;
  });
}

function codePoint(value: number, whole: string): string {
  if (!Number.isFinite(value) || value <= 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return whole;
  return String.fromCodePoint(value);
}

const DROPPED_BLOCKS = new Set(["script", "style", "head", "template"]);
const BREAK_AFTER = new Set(["p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "table", "ul", "ol"]);

/**
 * One left-to-right pass (linear: every search starts where the last one ended, and a missing end drops the rest): text is
 * kept, a comment and a script/style/head/template block are dropped whole, <br> and the end of a block become a line
 * break, <li> starts "- ", every other tag is dropped.
 */
export function htmlToText(html: string): string {
  const source = html.slice(0, MAX_HTML);
  // ASCII only, so every index of `lower` is the same index of `source` ("İ".toLowerCase() is two code units)
  const lower = asciiLower(source);
  const out: string[] = [];
  let at = 0;
  while (at < source.length) {
    const open = source.indexOf("<", at);
    if (open < 0) {
      out.push(source.slice(at));
      break;
    }
    out.push(source.slice(at, open));
    if (lower.startsWith("<!--", open)) {
      const close = lower.indexOf("-->", open + 4);
      if (close < 0) break;
      out.push(" ");
      at = close + 3;
      continue;
    }
    const close = source.indexOf(">", open + 1);
    if (close < 0) break;
    const tag = /^<\s*(\/?)\s*([a-z][a-z0-9]{0,15})/.exec(lower.slice(open, Math.min(close + 1, open + 40)));
    at = close + 1;
    if (!tag) continue;
    const [, slash, name] = tag;
    if (!slash && DROPPED_BLOCKS.has(name)) {
      const end = lower.indexOf(`</${name}`, at);
      if (end < 0) break;
      const after = lower.indexOf(">", end);
      if (after < 0) break;
      out.push(" ");
      at = after + 1;
    } else if (name === "br" || (slash && BREAK_AFTER.has(name))) {
      out.push("\n");
    } else if (!slash && name === "li") {
      out.push("- ");
    }
  }
  return foldBlank(decodeEntities(out.join("")));
}

/** A–Z to a–z and nothing else: the length never changes. */
export function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

function foldBlank(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The text kept: the text part when it holds anything, else the HTML part as text; cut to MAX_TEXT; empty = null. */
export function plainBody(email: { text: string | null; html: string | null }): string | null {
  const text = email.text && email.text.trim() !== "" ? foldBlank(email.text) : email.html ? htmlToText(email.html) : "";
  const cut = text.slice(0, MAX_TEXT).trim();
  return cut === "" ? null : cut;
}

/** Our inbound local parts: leads-<32 hex>, bcc-<32 hex>, inbox-<32 hex> (EML-07), reply+<32 hex>. */
export const LOCAL_PART = /^(?:leads-|bcc-|inbox-|reply\+)[0-9a-f]{32}$/;

/**
 * The local parts on our inbound domain among the ENVELOPE recipients, lower case, each once, at most `max`. An address on
 * another domain, or a local part of another shape, is not ours. The To and Cc headers are never passed here.
 */
export function ourLocalParts(addresses: readonly string[], domain: string, max = 5): string[] {
  const out: string[] = [];
  for (const raw of addresses) {
    const address = raw.trim().toLowerCase();
    const at = address.lastIndexOf("@");
    if (at <= 0 || address.slice(at + 1) !== domain) continue;
    const local = address.slice(0, at);
    if (!LOCAL_PART.test(local) || out.includes(local)) continue;
    out.push(local);
    if (out.length >= max) break;
  }
  return out;
}
