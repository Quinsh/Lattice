import { createWikilinkIndex, type WikilinkIndex } from "./wikilinks.ts";
import type { AtomicNote, LinkEvidence } from "./types.ts";

export interface ContextAttractionResult {
  score: number;
  evidence?: LinkEvidence;
  bypassTopK?: boolean;
}

const EMAIL_RE = /\b[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,63}\b/gi;
const HANDLE_RE = /(?:^|\s)@([A-Za-z0-9_.-]{2,})/g;
const URL_RE = /\bhttps?:\/\/([^\s/$.?#].[^\s]*)/gi;
const STREET_ADDRESS_RE =
  /\b\d{1,5}\s+[A-Z][a-zA-Z]+(?:\s+[A-Za-z0-9.-]+){0,3}\s+(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Ln|Lane|Dr|Drive|Way|Ct|Court|Pl|Place|Pkwy|Parkway)\b/g;
const PHONE_RE = /(?:^|\s)(\+?\d[\d ().-]{5,30}\d)(?=\s|$)/g;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WIKILINK_RE = /\[\[([^[\]|]+)(?:\|[^[\]]*)?\]\]/g;
const TAG_RE = /(?:^|\s)#([\p{L}\p{M}\p{N}_-]+)/gu;

const DISQUALIFYING_ACCOUNT_RE =
  /\b(?:recovery|backup|login|password|reset|2fa|auth|username)\b|\bmy\s+email\s+is\b/i;

const OUTREACH_ACTION_RE =
  /\b(?:write|email|coldmail|cold-mail|mail|outreach|reach\s+out|send|message|ping|follow\s*-?\s*up|reply|invite|contact)\b/i;

const GENERIC_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "yahoo.com",
  "hotmail.com",
  "outlook.com",
  "icloud.com",
  "proton.me",
  "protonmail.com",
  "example.com",
  "example.org",
  "aol.com",
  "live.com",
  "me.com",
]);

// Common sentence starters, imperative verbs, and generic words that frequently
// appear capitalized at the beginning of a jot and are NOT proper nouns.
const CAPITALIZED_STOPWORDS = new Set([
  "A",
  "An",
  "The",
  "My",
  "Our",
  "Your",
  "His",
  "Her",
  "Their",
  "This",
  "That",
  "These",
  "Those",
  "To",
  "For",
  "With",
  "In",
  "On",
  "At",
  "From",
  "By",
  "About",
  "Near",
  "After",
  "Before",
  "Book",
  "Write",
  "Buy",
  "Email",
  "Mail",
  "Last",
  "First",
  "Next",
  "Plan",
  "Draft",
  "Send",
  "Pick",
  "Take",
  "Keep",
  "Make",
  "Call",
  "Read",
  "Walk",
  "Listen",
  "Ask",
  "Tell",
  "Remind",
  "Meet",
  "See",
  "Visit",
  "Message",
  "Ping",
  "Invite",
  "Contact",
  "Reply",
  "Follow",
  "Note",
  "Notes",
  "Evening",
  "Morning",
  "Afternoon",
  "Today",
  "Tomorrow",
  "Yesterday",
  "Hotel",
  "Coffee",
  "Train",
  "Memory",
  "Prototype",
  "Tune",
  "Local",
  "Review",
  "Test",
  "Trace",
  "Simplify",
  "Document",
  "Try",
  "Update",
  "Organize",
  "Clear",
  "Schedule",
  "Explore",
  "Associative",
  "Sketch",
  "Collect",
  "Revisit",
  "Patterns",
  "Outline",
  "Fix",
  "Add",
  "Build",
  "Check",
  "Clean",
  "Create",
  "Delete",
  "Design",
  "Finish",
  "Move",
  "Open",
  "Prepare",
  "Research",
  "Save",
  "Set",
  "Share",
  "Start",
  "Stop",
  "Study",
  "Think",
  "Watch",
  "Work",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
]);

function noteRawText(note: AtomicNote): string {
  return (note.text || note.markdown || "")
    .replace(/^[^\S\r\n]*[-*+]\s+\[[ xX]\]\s+/gm, "")
    .replace(/^[^\S\r\n]*\[[ xX]\]\s+/gm, "")
    .replace(/^[^\S\r\n]*[-*+]\s+/gm, "")
    .trim();
}

function extractContactInfo(text: string): {
  emails: string[];
  handles: string[];
  phones: string[];
  streets: string[];
  extraWordCount: number;
} {
  const emails = [...(text.match(EMAIL_RE) ?? [])].map((s) => s.toLowerCase());
  const withoutEmails = text.replace(EMAIL_RE, " ");

  const handles: string[] = [];
  HANDLE_RE.lastIndex = 0;
  let hm: RegExpExecArray | null;
  while ((hm = HANDLE_RE.exec(withoutEmails)) !== null) {
    handles.push(`@${hm[1].toLowerCase()}`);
  }

  const streets = [...(withoutEmails.match(STREET_ADDRESS_RE) ?? [])];
  const withoutStreets = withoutEmails
    .replace(HANDLE_RE, " ")
    .replace(STREET_ADDRESS_RE, " ");

  const phones: string[] = [];
  const remainder = withoutStreets.replace(PHONE_RE, (match, candidate: string) => {
    const digits = candidate.replace(/\D/g, "");
    if (ISO_DATE_RE.test(candidate) || digits.length < 7 || digits.length > 15) return match;
    phones.push(candidate);
    return " ";
  });

  const extraWords = remainder
    .replace(/[^\p{L}\p{N}\p{M}\s'-]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  return {
    emails,
    handles,
    phones,
    streets,
    extraWordCount: extraWords.length,
  };
}

function contactRole(text: string) {
  if (!text) return;
  if (DISQUALIFYING_ACCOUNT_RE.test(text)) return "account";
  const info = extractContactInfo(text);
  if (info.emails.length || info.handles.length || info.phones.length || info.streets.length) {
    return info.extraWordCount <= 3 ? "contact" : undefined;
  }
  if (OUTREACH_ACTION_RE.test(text)) return "outreach";
}

export function isBareContactNote(note: AtomicNote) {
  return contactRole(note.contextText ?? noteRawText(note)) === "contact";
}

export function isOutreachActionNote(note: AtomicNote) {
  return contactRole(note.contextText ?? noteRawText(note)) === "outreach";
}

function recipientScore(outreach: AtomicNote, contact: AtomicNote, count: number) {
  let factor = 1;
  if (outreach.captureOrder !== undefined && contact.captureOrder !== undefined) {
    const diff = contact.captureOrder - outreach.captureOrder;
    if (diff > 4) factor = 0.78;
    else if (diff < 0 && diff >= -4) factor = 0.65;
    else if (diff <= 0) factor = 0.5;
  }
  return Math.round(0.72 / count * factor * 10000) / 10000;
}

const GENERIC_ACRONYMS = new Set(["AM", "PM", "OK", "TODO", "FIXME", "TBD", "FYI", "TBA"]);

// ASCII word boundaries split Méndez and O’Brien and allow two different
// hyphenated names to match on a fragment. Match whole names in NFC.
const NAME_PART = String.raw`(?:\p{Lu}['’])?\p{Lu}\p{Ll}+(?:[-’']\p{Lu}\p{Ll}+)*`;
const NAME_RE = new RegExp(
  String.raw`(?:^|[^\p{L}\p{M}\p{N}_])(${NAME_PART}(?:[ \t]+${NAME_PART}){0,3})(?![\p{L}\p{M}\p{N}_])`, "gu",
);
const nameKey = (value: string) => value.toLowerCase().replaceAll("’", "'");

// A paragraph, quoted sentence or checklist can begin well after offset 0.
// The whitespace around headings/lists is meaningful here, unlike embedding.
function startsThought(prose: string, at: number) {
  const before = prose.slice(Math.max(0, at - 64), at);
  return /(?:^|[.!?。！？:\r\n])[ \t"'“‘(]*(?:\[[ xX]\][ \t]*)?$/.test(before);
}

function extractSpecificReferences(text: string) {
  const refs = new Map<string, string>();
  const individual = new Set<string>();

  // 1. Exact email addresses
  for (const match of text.match(EMAIL_RE) ?? []) {
    const key = `email:${match.toLowerCase()}`;
    refs.set(key, match);
  }

  // 2. Exact @handles
  const withoutEmails = text.replace(EMAIL_RE, " ");
  HANDLE_RE.lastIndex = 0;
  let hm: RegExpExecArray | null;
  while ((hm = HANDLE_RE.exec(withoutEmails)) !== null) {
    const handle = `@${hm[1]}`;
    refs.set(`handle:${handle.toLowerCase()}`, handle);
  }

  // 3. Specific URL domains (excluding generic webmail/example domains)
  URL_RE.lastIndex = 0;
  let um: RegExpExecArray | null;
  while ((um = URL_RE.exec(text)) !== null) {
    const host = um[1].split(/[/?#]/)[0]?.replace(/^www\./i, "").toLowerCase();
    if (host && !GENERIC_EMAIL_DOMAINS.has(host)) {
      refs.set(`domain:${host}`, host);
    }
  }

  // Strip wikilinks & hashtags before extracting capitalized phrases/proper nouns
  const prose = withoutEmails.normalize()
    .replace(WIKILINK_RE, " ")
    .replace(HANDLE_RE, " ")
    .replace(URL_RE, " ")
    .replace(TAG_RE, " ");

  // 4. Keep complete names and pairs, and record whether a given word
  // occurs independently. "Jordan Park" and "Jordan Lee" can be different
  // people. Never turn two consecutive paragraphs into a single entity.
  for (const match of prose.matchAll(NAME_RE)) {
    const words = match[1].split(/[ \t]+/);
    while (words.length && CAPITALIZED_STOPWORDS.has(words[0])) words.shift();
    if (words.length >= 2) {
      const phrase = words.join(" ");
      refs.set(`entity:${nameKey(phrase)}`, phrase);
      for (let i = 0; i + 1 < words.length; i++) {
        const pair = `${words[i]} ${words[i + 1]}`;
        refs.set(`entity:${nameKey(pair)}`, pair);
      }
    }
    for (const word of words) {
      if (word.length < 3 || CAPITALIZED_STOPWORDS.has(word)) continue;
      const key = `proper:${nameKey(word)}`;
      refs.set(key, word);
      if (words.length !== 1) continue;
      const at = match.index! + match[0].length - word.length;
      if (prose === word || !startsThought(prose, at)) individual.add(key);
    }
  }

  // 5. Specific uppercase acronyms (2+ letters, e.g. MIT, NYC, API)
  const acronymRe = /\b([A-Z]{2,6})\b/g;
  let am: RegExpExecArray | null;
  while ((am = acronymRe.exec(prose)) !== null) {
    const acr = am[1];
    if (GENERIC_ACRONYMS.has(acr)) continue;
    refs.set(`acronym:${acr.toLowerCase()}`, acr);
  }

  return { refs, individual };
}

// The bundled English tokenizer collapses many unrelated script runs to
// unknown tokens. Require a shared written cue when both notes are mostly
// CJK. Explicit user-authored references remain independent of this guard.
function scriptCues(text: string) {
  // Compare Hangul syllables, even if an editor stored separate Jamo.
  // Shared vowel components alone can otherwise link unrelated words.
  text = text.normalize();
  const runs = text.match(/[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]+/gu);
  if (!runs || runs.join("").length < (text.match(/\p{L}/gu)?.length ?? 0) / 2) return;
  const cues = new Set<string>();
  for (const run of runs) {
    const characters = Array.from(run);
    for (let i = 1; i < characters.length; i++) cues.add(characters[i - 1] + characters[i]);
  }
  if (cues.size === 0) cues.add(runs.join(""));
  return cues;
}

function describe(text: string, preview?: string, contextText?: string, embeddingText?: string) {
  const source = contextText ?? text;
  const tags = new Set<string>();
  for (const [, tag] of source.matchAll(TAG_RE)) tags.add(tag.normalize().toLowerCase());
  // Keep examples in the text similarity guard but out of inferred
  // contacts and shared references. Raw API callers may only have a title.
  const prose = contextText ?? (preview?.includes("\n") && preview.replace(/\s+/g, " ") === text ? preview : text);
  // UUID letters can make a short Chinese note look mostly Latin. Only
  // language cues follow the model prose. Reference rules keep the markup.
  return { text, preview, contextText, embeddingText, tags, role: contactRole(source),
    ...extractSpecificReferences(prose), cues: scriptCues(embeddingText ?? text) };
}

type Description = ReturnType<typeof describe>;

function reference(a: Description, b: Description) {
  if (!a.refs.size || !b.refs.size) return;
  let weak: string | undefined;
  for (const [key, display] of a.refs) {
    if (!b.refs.has(key)) continue;
    if (key.startsWith("proper:")) {
      // Require one independent mid-sentence use or a standalone name.
      if (!a.individual.has(key) && !b.individual.has(key)) continue;
    } else if (!key.startsWith("acronym:")) {
      return display;
    }
    weak ??= display;
  }
  return weak;
}

const NONE: ContextAttractionResult = { score: 0 };

function match(
  kind: LinkEvidence["kind"], label: string, score: number,
): ContextAttractionResult {
  return {
    score,
    evidence: { kind, label, textScore: 0, contextScore: score },
    bypassTopK: kind === "wikilink" || undefined,
  };
}

/** Reuse only text-derived facts. Targets, counts and capture orders can
 * change independently of the prose and always come from this snapshot. */
export function createContextIndex(notes: readonly AtomicNote[], prior?: readonly Description[], spaceLinks?: WikilinkIndex) {
  const facts = notes.map((note, i) => {
    const text = noteRawText(note);
    const previous = prior?.[i];
    return previous?.text === text && previous.preview === note.previewText && previous.contextText === note.contextText
      && previous.embeddingText === note.embeddingText
      ? previous : describe(text, note.previewText, note.contextText, note.embeddingText);
  });
  const links = notes.some((n) => (n.markdown ?? n.text).includes("[["))
    ? spaceLinks ?? createWikilinkIndex(notes) : undefined;
  const outreachCount = facts.filter((f) => f.role === "outreach").length;
  const tagCounts = new Map<string, number>();
  for (const { tags } of facts) {
    for (const tag of tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
  }

  function allowsText(i: number, j: number): boolean {
    const a = facts[i], b = facts[j];
    if (a.role === "account" && (b.role === "outreach" || b.role === "contact") ||
        b.role === "account" && (a.role === "outreach" || a.role === "contact")) return false;
    if (!a.cues || !b.cues) return true;
    const [small, large] = a.cues.size < b.cues.size ? [a.cues, b.cues] : [b.cues, a.cues];
    for (const cue of small) if (large.has(cue)) return true;
    return false;
  }

  function pair(i: number, j: number): ContextAttractionResult {
    const a = facts[i], b = facts[j];
    if (links && explicit.length) {
      const target = links.reference(notes[i].id, notes[j].id) ?? links.reference(notes[j].id, notes[i].id);
      if (target) return match("wikilink", `Wikilink [[${target}]]`, 0.92);
    }
    const recipient = a.role === "outreach" && b.role === "contact"
      ? recipientScore(notes[i], notes[j], outreachCount)
      : b.role === "outreach" && a.role === "contact"
        ? recipientScore(notes[j], notes[i], outreachCount) : 0;
    const shared = reference(a, b);
    if (shared && recipient < 0.65) return match("shared-reference", `Shared reference: ${shared}`, 0.65);

    let tagScore = 0, tagName = "";
    if (a.tags.size && b.tags.size) {
      for (const tag of a.tags) {
        if (!b.tags.has(tag)) continue;
        const score = Math.round(4500 / tagCounts.get(tag)!) / 10000;
        if (score > tagScore) {
          tagScore = score;
          tagName = tag;
        }
      }
    }
    if (tagScore > recipient) return match("tag", `Shared #${tagName}`, tagScore);
    if (recipient) {
      return match("recipient-context", outreachCount > 1
        ? "Possible recipient (ambiguous)" : "Sequential recipient match", recipient);
    }
    return NONE;
  }
  // A changed title can resolve an old link, even if the linking text
  // itself is untouched. Include resolved endpoints in the reuse key.
  const explicit: Array<[number, number]> = [];
  if (links) {
    const indices = new Map(notes.map((note, i) => [note.id, i]));
    notes.forEach(({ id }, i) => {
      for (const target of links.outgoing(id)) {
        const j = indices.get(target.id);
        if (j !== undefined && (i < j || !links.reference(target.id, id))) explicit.push([Math.min(i, j), Math.max(i, j)]);
      }
    });
  }
  const reuseKey = JSON.stringify([outreachCount, [...tagCounts], explicit]);
  return { allowsText, pair, reuseKey, explicit, facts };
}

/** Standalone diagnostic for callers scoring just one pair. */
export function computeContextAttraction(
  a: AtomicNote, b: AtomicNote, spaceNotes: AtomicNote[],
): ContextAttractionResult {
  if (a.id === b.id) return NONE;
  return createContextIndex([a, b, ...spaceNotes.filter((n) => n.id !== a.id && n.id !== b.id)]).pair(0, 1);
}
