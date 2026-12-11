import type { AtomicNote, LinkEvidence } from "./types.ts";

export interface ContextAttractionResult {
  score: number;
  evidence?: LinkEvidence;
  bypassTopK?: boolean;
}

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const HANDLE_RE = /(?:^|\s)@([A-Za-z0-9_.-]{2,})/g;
const URL_RE = /\bhttps?:\/\/([^\s/$.?#].[^\s]*)/gi;
const STREET_ADDRESS_RE =
  /\b\d{1,5}\s+[A-Z][a-zA-Z]+(?:\s+[A-Za-z0-9.-]+){0,3}\s+(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Ln|Lane|Dr|Drive|Way|Ct|Court|Pl|Place|Pkwy|Parkway)\b/g;
const PHONE_RE = /(?:^|\s)(\+?\d[\d\s().-]{6,}\d)(?=\s|$)/g;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WIKILINK_RE = /\[\[([^[\]|]+)(?:\|[^[\]]*)?\]\]/g;
const TAG_RE = /(?:^|\s)#([a-zA-Z0-9_-]+)/g;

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
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, "")
    .replace(/^\s*\[[ xX]\]\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .trim();
}

function extractWikilinks(note: AtomicNote): string[] {
  const sources = [note.text, note.markdown].filter(Boolean) as string[];
  const targets = new Set<string>();
  for (const src of sources) {
    WIKILINK_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = WIKILINK_RE.exec(src)) !== null) {
      const target = match[1].trim();
      if (target) targets.add(target);
    }
  }
  return [...targets];
}

function checkWikilinkMatch(
  a: AtomicNote,
  b: AtomicNote,
): ContextAttractionResult | null {
  const checkDirection = (
    source: AtomicNote,
    targetNote: AtomicNote,
  ): string | null => {
    const links = extractWikilinks(source);
    if (links.length === 0) return null;
    const targetIdLower = targetNote.id.toLowerCase();
    const targetClean = noteRawText(targetNote).toLowerCase();
    const targetFirstLine = targetClean.split(/\n/)[0]?.trim() ?? "";

    for (const rawTarget of links) {
      const t = rawTarget.toLowerCase();
      if (
        t === targetIdLower ||
        t === targetClean ||
        t === targetFirstLine ||
        (t.length >= 3 && targetFirstLine.startsWith(t))
      ) {
        return rawTarget;
      }
    }
    return null;
  };

  const matched = checkDirection(a, b) ?? checkDirection(b, a);
  if (!matched) return null;

  return {
    score: 0.92,
    evidence: {
      kind: "wikilink",
      label: `Wikilink [[${matched}]]`,
      textScore: 0,
      contextScore: 0.92,
    },
    bypassTopK: true,
  };
}

function extractPhoneMatches(text: string): string[] {
  const matches: string[] = [];
  PHONE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PHONE_RE.exec(text)) !== null) {
    const candidate = m[1].trim();
    if (ISO_DATE_RE.test(candidate)) continue;
    const digits = candidate.replace(/\D/g, "");
    if (digits.length >= 7 && digits.length <= 15) {
      matches.push(candidate);
    }
  }
  return matches;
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

  const phones = extractPhoneMatches(withoutStreets);
  let remainder = withoutStreets;
  for (const p of phones) {
    remainder = remainder.replace(p, " ");
  }

  const extraWords = remainder
    .replace(/[^\w\s'-]/g, " ")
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

export function isBareContactNote(note: AtomicNote): boolean {
  const text = noteRawText(note);
  if (!text || DISQUALIFYING_ACCOUNT_RE.test(text)) return false;

  const info = extractContactInfo(text);
  const hasContact =
    info.emails.length > 0 ||
    info.handles.length > 0 ||
    info.phones.length > 0 ||
    info.streets.length > 0;

  return hasContact && info.extraWordCount <= 3;
}

export function isOutreachActionNote(note: AtomicNote): boolean {
  const text = noteRawText(note);
  if (!text || DISQUALIFYING_ACCOUNT_RE.test(text)) return false;
  if (isBareContactNote(note)) return false;

  const info = extractContactInfo(text);
  // Notes that already include their own contact/address are already paired.
  if (
    info.emails.length > 0 ||
    info.handles.length > 0 ||
    info.phones.length > 0 ||
    info.streets.length > 0
  ) {
    return false;
  }

  return OUTREACH_ACTION_RE.test(text);
}

function checkRecipientContext(
  a: AtomicNote,
  b: AtomicNote,
  spaceNotes: AtomicNote[],
): ContextAttractionResult | null {
  const aOutreach = isOutreachActionNote(a);
  const bBare = isBareContactNote(b);
  const bOutreach = isOutreachActionNote(b);
  const aBare = isBareContactNote(a);

  let outreachNote: AtomicNote | null = null;
  let addressNote: AtomicNote | null = null;
  if (aOutreach && bBare) {
    outreachNote = a;
    addressNote = b;
  } else if (bOutreach && aBare) {
    outreachNote = b;
    addressNote = a;
  } else {
    return null;
  }

  const outreach = spaceNotes.filter(isOutreachActionNote);
  const competingCount = Math.max(
    1,
    outreach.some((n) => n.id === outreachNote!.id)
      ? outreach.length
      : outreach.length + 1,
  );

  let orderFactor = 1.0;
  if (
    typeof outreachNote.captureOrder === "number" &&
    typeof addressNote.captureOrder === "number"
  ) {
    const diff = addressNote.captureOrder - outreachNote.captureOrder;
    if (diff > 0 && diff <= 4) {
      orderFactor = 1.0;
    } else if (diff > 4) {
      orderFactor = 0.78;
    } else if (diff < 0 && diff >= -4) {
      orderFactor = 0.65;
    } else {
      orderFactor = 0.5;
    }
  }

  const rawScore = (0.72 / competingCount) * orderFactor;
  const score = Math.round(rawScore * 10000) / 10000;
  if (score <= 0) return null;

  return {
    score,
    evidence: {
      kind: "recipient-context",
      label:
        competingCount > 1
          ? "Possible recipient (ambiguous)"
          : "Sequential recipient match",
      textScore: 0,
      contextScore: score,
    },
  };
}

function extractSpecificReferences(note: AtomicNote): Map<string, string> {
  const text = noteRawText(note);
  const refs = new Map<string, string>();
  if (!text) return refs;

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
  const prose = withoutEmails
    .replace(WIKILINK_RE, " ")
    .replace(HANDLE_RE, " ")
    .replace(URL_RE, " ")
    .replace(TAG_RE, " ");

  // 4. Multi-word capitalized names/entities (e.g. "Henry Kim", "New York")
  const multiCapRe = /\b([A-Z][a-z]{1,}(?:\s+[A-Z][a-z]{1,}){1,3})\b/g;
  let mm: RegExpExecArray | null;
  while ((mm = multiCapRe.exec(prose)) !== null) {
    const words = mm[1].split(/\s+/);
    while (words.length > 0 && CAPITALIZED_STOPWORDS.has(words[0])) {
      words.shift();
    }
    if (words.length >= 2) {
      const phrase = words.join(" ");
      refs.set(`entity:${phrase.toLowerCase()}`, phrase);
      for (let i = 0; i + 1 < words.length; i++) {
        const pair = `${words[i]} ${words[i + 1]}`;
        refs.set(`entity:${pair.toLowerCase()}`, pair);
      }
    }
  }

  // 5. Single capitalized proper nouns (excluding common sentence-starter stopwords)
  const singleCapRe = /\b([A-Z][a-z]{2,})\b/g;
  let sm: RegExpExecArray | null;
  while ((sm = singleCapRe.exec(prose)) !== null) {
    const word = sm[1];
    if (CAPITALIZED_STOPWORDS.has(word)) continue;
    refs.set(`proper:${word.toLowerCase()}`, word);
  }

  // 6. Specific uppercase acronyms (2+ letters, e.g. MIT, NYC, API)
  const acronymRe = /\b([A-Z]{2,6})\b/g;
  let am: RegExpExecArray | null;
  while ((am = acronymRe.exec(prose)) !== null) {
    const acr = am[1];
    if (acr === "AM" || acr === "PM" || acr === "OK") continue;
    refs.set(`acronym:${acr.toLowerCase()}`, acr);
  }

  return refs;
}

function checkSharedReference(
  a: AtomicNote,
  b: AtomicNote,
): ContextAttractionResult | null {
  const refsA = extractSpecificReferences(a);
  if (refsA.size === 0) return null;
  const refsB = extractSpecificReferences(b);
  if (refsB.size === 0) return null;

  let matchedDisplay: string | null = null;
  // Prefer multi-word entity or exact email/handle/domain over single proper noun
  for (const [key, display] of refsA) {
    if (!refsB.has(key)) continue;
    // Sentence-initial capitalization alone is not evidence of a name.
    // Keep matches elsewhere in the text and standalone name cards.
    if (key.startsWith("proper:")) {
      const initialOnly = (note: AtomicNote) => {
        const text = noteRawText(note);
        return text.length > display.length && text.lastIndexOf(display) === 0;
      };
      if (initialOnly(a) && initialOnly(b)) continue;
    }
    if (
      key.startsWith("entity:") ||
      key.startsWith("email:") ||
      key.startsWith("handle:") ||
      key.startsWith("domain:")
    ) {
      matchedDisplay = display;
      break;
    }
    if (!matchedDisplay) {
      matchedDisplay = display;
    }
  }

  if (!matchedDisplay) return null;

  return {
    score: 0.65,
    evidence: {
      kind: "shared-reference",
      label: `Shared reference: ${matchedDisplay}`,
      textScore: 0,
      contextScore: 0.65,
    },
  };
}

function extractTags(note: AtomicNote): string[] {
  const text = noteRawText(note);
  const tags = new Set<string>();
  TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TAG_RE.exec(text)) !== null) {
    tags.add(m[1].toLowerCase());
  }
  return [...tags];
}

function checkSharedTag(
  a: AtomicNote,
  b: AtomicNote,
  spaceNotes: AtomicNote[],
): ContextAttractionResult | null {
  const tagsA = extractTags(a);
  if (tagsA.length === 0) return null;
  const tagsB = new Set(extractTags(b));
  const shared = tagsA.filter((t) => tagsB.has(t));
  if (shared.length === 0) return null;

  let bestTag = shared[0];
  let bestScore = 0;

  for (const tag of shared) {
    let countInSpace = 0;
    for (const n of spaceNotes) {
      if (extractTags(n).includes(tag)) {
        countInSpace++;
      }
    }
    countInSpace = Math.max(2, countInSpace);
    const score = Math.min(0.32, 0.45 / countInSpace);
    if (score > bestScore) {
      bestScore = score;
      bestTag = tag;
    }
  }

  const rounded = Math.round(bestScore * 10000) / 10000;
  return {
    score: rounded,
    evidence: {
      kind: "tag",
      label: `Shared #${bestTag}`,
      textScore: 0,
      contextScore: rounded,
    },
  };
}

/**
 * Computes non-embedding contextual attraction between two notes (Section 2.2 & 3).
 */
export function computeContextAttraction(
  a: AtomicNote,
  b: AtomicNote,
  spaceNotes: AtomicNote[],
): ContextAttractionResult {
  if (a.id === b.id) return { score: 0 };

  const candidates: ContextAttractionResult[] = [];

  const wikilink = checkWikilinkMatch(a, b);
  if (wikilink) candidates.push(wikilink);

  const recipient = checkRecipientContext(a, b, spaceNotes);
  if (recipient) candidates.push(recipient);

  const sharedRef = checkSharedReference(a, b);
  if (sharedRef) candidates.push(sharedRef);

  const sharedTag = checkSharedTag(a, b, spaceNotes);
  if (sharedTag) candidates.push(sharedTag);

  if (candidates.length === 0) return { score: 0 };

  let best = candidates[0];
  let bypassTopK = Boolean(best.bypassTopK);
  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.bypassTopK) bypassTopK = true;
    if (c.score > best.score) {
      best = c;
    }
  }

  return {
    score: best.score,
    evidence: best.evidence,
    bypassTopK: bypassTopK || undefined,
  };
}
