import type { MenuOption } from '../domain/types.js';
import { spokenDigits } from '../domain/phone.js';
import { secretIn } from '../domain/secrets.js';

/**
 * What is on the other end of the line right now? Rules first, because they answer in
 * microseconds and cost nothing on a long hold. The model is only asked when these are unsure.
 */
export type HeardKind =
  | 'menu' | 'announcement' | 'survey' | 'human' | 'maybe_human'
  | 'spoken_question' | 'asks_identifier' | 'asks_secret' | 'voicemail' | 'closed';

export interface Heard {
  kind: HeardKind;
  confidence: number;
  options: MenuOption[];
  /** The identifier or secret being asked for. */
  field?: string;
  /** Human score, 0 to 1, kept for every utterance so holds can show their confidence. */
  human: number;
  /** Sounds like tape: stock phrases, or word for word what we already heard. */
  recorded: boolean;
}

export interface ListenContext {
  onHold: boolean;
  /** Recorded lines repeat. People do not repeat themselves word for word. */
  heardBefore: string[];
  /** Set when we just asked "is someone there?" */
  probing: boolean;
  /** Seconds since the last words on the line. */
  quietFor: number;
}

const DIGITS: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  star: '*', asterisk: '*', pound: '#', hash: '#', 'the star key': '*', 'the pound key': '#',
};
const KEY = String.raw`(?:the\s+)?(\d|zero|one|two|three|four|five|six|seven|eight|nine|star|asterisk|pound|hash)\b(?:\s+key)?`;
const PRESS = String.raw`(?:please\s+)?(?:press|dial|select|choose|push|hit)\s+(?:or\s+say\s+)?`;
const LEAD = String.raw`(?:for|to|if\s+you(?:\s+(?:are|have|would\s+like|want|need|wish)|['’]re|['’]d\s+like)?(?:\s+to)?|if|regarding|about)`;
const toDigit = (raw: string) => DIGITS[raw.toLowerCase()] ?? raw;

export function parseOptions(text: string): MenuOption[] {
  const labelFirst = [...text.matchAll(new RegExp(String.raw`\b${LEAD}\s+([^.;]{2,90}?),?\s*${PRESS}${KEY}`, 'gi'))]
    .map((m) => ({ digit: toDigit(m[2]!), label: m[1]!, at: m.index }));
  const keyFirst = [...text.matchAll(new RegExp(String.raw`\b${PRESS}${KEY}\s*,?\s*${LEAD}\s+([^.;,]{2,90}?)(?=[.;,]|\s+(?:press|dial|or\s+press|and\s+press)\b|$)`, 'gi'))]
    .map((m) => ({ digit: toDigit(m[1]!), label: m[2]!, at: m.index }));
  const pick = labelFirst.length > keyFirst.length ? labelFirst
    : keyFirst.length > labelFirst.length ? keyFirst
    : (labelFirst[0]?.at ?? 1e9) <= (keyFirst[0]?.at ?? 1e9) ? labelFirst : keyFirst;
  const seen = new Set<string>();
  return pick
    .map((o) => ({ digit: o.digit, label: o.label.trim().replace(/[,\s]+$/, '') }))
    .filter((o) => !seen.has(o.digit) && seen.add(o.digit));
}

export const plain = (t: string): string => t.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Word overlap, 0 to 1. Good enough to recognise the same recording through a phone line. */
export function similar(a: string, b: string): number {
  const A = new Set(plain(a).split(' ')); const B = new Set(plain(b).split(' '));
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / Math.max(1, A.size + B.size - both);
}

const VOICEMAIL = /\b(leave (?:a|your|us a) (?:brief |short |detailed )?message|(?:at|after) the (?:tone|beep)|voice ?mail|mailbox (?:is|of))\b/i;
const CLOSED = /\b((?:we|our offices?|the office|our lines?|office) (?:is |are )(?:currently |now )?closed|outside (?:of )?(?:our )?(?:normal |regular )?(?:business|office|opening|working) hours|call (?:us )?back during (?:our )?(?:normal |regular )?(?:business|office|opening|working) hours)\b/i;
const SURVEY = /\b(survey|rate your experience|your feedback)\b/i;
const CALLBACK_OFFER = /\b(call ?back|call you back|keep your place in (?:line|the queue))\b/i;
const RECORDED = /\b(your call is (?:very )?important|(?:please )?(?:continue to |remain on |stay on )(?:hold|the line)|please hold|thank you for (?:your patience|holding|waiting|continuing)|all (?:of )?our|currently (?:busy|assisting|helping|experiencing)|will be (?:answered|with you)|next available|estimated wait|in the order|visit (?:us|our)|our website|calls? (?:may|will|is|are) (?:be )?(?:being )?(?:recorded|monitored)|quality (?:and|or|assurance|purposes)|did you know|dot com|you are (?:now )?(?:number|caller)|in the queue|higher than (?:normal|usual)|options have (?:recently )?changed|listen carefully|we apologi[sz]e|connecting you|transferring your call)\b/gi;
const ROBOT = /\b(virtual (?:assistant|agent)|automated (?:assistant|system|attendant)|in a few words|you can say things like|please say|tell me (?:briefly )?(?:why|what)|main menu)\b/i;
const NAMED = /\b(this is (?!a\b|an\b|the\b|your\b|not\b|our\b|to\b)[a-z]+|my name(?:'s| is)|you(?:'re| are) (?:speaking|through) (?:with|to)|[a-z]+ (?:speaking|here)\b(?! (?:to|with)))/i;
const OFFERS_HELP = /\b(how (?:can|may|could) (?:i|we) (?:help|assist)|what can i (?:do|help)|how can i be of|what(?:'s| is) (?:this|it) (?:regarding|about|concerning))\b/i;
const TALKS_TO_ME = /\b(who am i (?:speaking|talking)|who(?:'s| is) (?:this|calling)|are you (?:there|still there)|can you hear me|(?:can|could|may) i (?:have|get|take|ask)|is (?:anyone|anybody|someone) there|thanks? (?:so much )?for holding[, ]+(?:this|my|i|sorry)|sorry (?:about|for) (?:the|that|your) wait)\b/i;
const GREETING = /\b(hello|hi|hey|good (?:morning|afternoon|evening)|namaste|namaskar)\b/i;
const FIRST_PERSON = /\b(i'm|i am|let me|i'll|i can)\b/i;

export function humanScore(text: string, ctx: ListenContext): number {
  const words = plain(text).split(' ').filter(Boolean).length;
  let s = 0;
  if (GREETING.test(text)) s += 0.2;
  if (NAMED.test(text)) s += 0.35;
  if (/\b(?!thank|we|i)[a-z]+ speaking\b(?! (?:to|with))/i.test(text)) s += 0.15;
  if (OFFERS_HELP.test(text)) s += 0.35;
  if (TALKS_TO_ME.test(text)) s += 0.45;
  if (FIRST_PERSON.test(text)) s += 0.1;
  if (ctx.onHold) s += 0.1;
  if (ctx.onHold && words <= 12 && ctx.quietFor > 5) s += 0.1;
  if (ctx.probing) s += 0.4;
  if (ROBOT.test(text)) s -= 0.8;
  s -= 0.4 * Math.min(2, (text.match(RECORDED) ?? []).length);
  if (/\b(press|dial)\s+(\d|zero|one|two|three|four|five|six|seven|eight|nine|star|pound)\b/i.test(text)) s -= 0.6;
  if (words > 40) s -= 0.2;
  if (words >= 4 && ctx.heardBefore.some((h) => similar(h, text) > 0.8)) s -= 0.6;
  return Math.max(0, Math.min(0.97, s));
}

const ASKS = /\b(?:enter|say|provide|key in|type|input|have|get|take|confirm|need|give me|tell me|what(?:'s| is)|verify)\b[^.?!]{0,30}?\b(?:your|the|an?)?\s*((?:\w+ ){0,2}(?:number|id|reference|code|postcode|zip code|email|address|name))\b/i;

/** Which detail is being requested, if any: "account number", "order id". */
export function identifierAsked(text: string): string | null {
  const m = ASKS.exec(text);
  if (!m) return null;
  return plain(m[1]!).replace(/^(?:(?:your|the|a|an|me|have|get|me your|digit|\d+)\s+)+/, '') || null;
}

export function listen(text: string, ctx: ListenContext): Heard {
  const human = humanScore(text, ctx);
  const stock = (text.match(RECORDED) ?? []).length;
  const recorded = (stock > 0 && plain(text).split(' ').length > 8) || ctx.heardBefore.some((h) => plain(h).split(' ').length >= 4 && similar(h, text) > 0.8);
  const base = { options: [] as MenuOption[], human, recorded };
  const options = parseOptions(text);

  if (VOICEMAIL.test(text) && options.length < 2) return { ...base, kind: 'voicemail', confidence: 0.9 };
  if (CLOSED.test(text)) return { ...base, kind: 'closed', confidence: 0.9 };
  if (options.length <= 1 && SURVEY.test(text)) return { ...base, kind: 'survey', confidence: 0.9 };
  if (options.length <= 1 && CALLBACK_OFFER.test(text) && /\bpress\b/i.test(text)) return { ...base, kind: 'announcement', confidence: 0.85 };
  if (options.length) return { ...base, options, kind: 'menu', confidence: 0.95 };

  const secret = secretIn(text);
  const asked = identifierAsked(text);
  const machineAsks = /\b(please )?(enter|key in|type|input)\b/i.test(text) || (/\bfollowed by\b/i.test(text)) || ROBOT.test(text);
  if (secret && machineAsks) return { ...base, kind: 'asks_secret', field: secret, confidence: 0.9 };
  if (asked && machineAsks) return { ...base, kind: 'asks_identifier', field: asked, confidence: 0.85 };
  if (ROBOT.test(text) || (!ctx.onHold && /\bsay\b.*\b(representative|agent|operator|yes|no)\b/i.test(text))) {
    return { ...base, kind: 'spoken_question', confidence: 0.8 };
  }
  if (human >= 0.65) return { ...base, kind: 'human', confidence: human };
  if (human >= 0.35) return { ...base, kind: 'maybe_human', confidence: human };
  return { ...base, kind: 'announcement', confidence: 1 - human };
}

const FIRM = "(?:the )?((?:[A-Z][\\w&'’]*)(?:\\s+(?:of |and |& )?[A-Z][\\w&'’]*){0,3})";
const WELCOME = new RegExp(`\\b(?:[Tt]hank you for calling|[Ww]elcome to|[Yy]ou(?:'ve| have) reached)\\s+${FIRM}`);
/** Small shops have no menu, and the opening words of a call can be lost while the line connects. A person says the name too. */
const PICKS_UP = new RegExp(`^(?:[Hh]ello|[Hh]i|[Gg]ood (?:morning|afternoon|evening)),? ${FIRM},? (?:[Tt]his is|[A-Z]\\w+ speaking|[Yy]ou(?:'re| are) (?:speaking|through)|[Hh]ow (?:can|may))`);

/** "Thank you for calling Acme Appliances." gives the business the name the caller never said. */
export function businessName(text: string): string | null {
  const name = (WELCOME.exec(text) ?? PICKS_UP.exec(text))?.[1];
  return name && !/^(Our|Your|A|An|This|Please|For|If|How|You|It|My|Sir|Madam)\b/.test(name) ? name : null;
}

/* ---- things a representative says once we have one ---- */
export const REP = {
  transfers: /\b(let me (?:transfer|put you through|pass you)|(?:i'll|i will|i'm going to|i am going to) (?:transfer|put you (?:through|on hold)|pass you)|transferring you|bear with me while i (?:transfer|connect)|please hold while i)\b/i,
  wrongDepartment: /\b(wrong (?:department|number|line|extension)|(?:don't|do not|can't|cannot) (?:handle|deal with|help with) (?:that|those|this)|different (?:department|team)|you(?:'ll| will)? need to (?:call|speak to|contact))\b/i,
  refusesAssistants: /\b((?:don't|do not|can't|cannot|won't) (?:accept|take|speak (?:to|with)|talk to|deal with) (?:\w+ )?(?:automated|robots?|bots?|machines?|ai|assistants?)|(?:stop|don't|do not) (?:ever )?call(?:ing)? (?:us|here|this number|again|me)\b|take (?:us|this number) off)\b/i,
  refusesRecording: /\b((?:don't|do not|can't|cannot) (?:consent|agree|want) (?:to )?(?:be(?:ing)? )?record(?:ed|ing)?|(?:not|don't|do not|stop) (?:be(?:ing)? )?record(?:ed|ing)?|turn off the recording)\b/i,
  asksIfRobot: /\b((?:are|is) (?:you|this) (?:a |an )?(?:robot|bot|machine|recording|ai|real|human|automated|computer)|am i (?:talking|speaking) to (?:a |an )?(?:robot|machine|computer|bot|ai|recording))\b/i,
  asksWhy: /\b(what(?:'s| is) (?:this|it|the call)?\s*(?:regarding|about|concerning|in regards?)|how (?:can|may) (?:i|we) help|what (?:do|does) (?:they|he|she|the customer) (?:need|want)|reason for|why are (?:you|they) calling)\b/i,
  asksWho: /\b(who(?:'s| is| am i)|(?:customer'?s?|caller'?s?|their|account holder'?s?|your|the) (?:full |first |last )?name)\b/i,
  waiting: /\b(ok(?:ay)?|sure|alright|no problem|of course|i'?ll (?:wait|hold)|go ahead|fine|yes|yeah)\b/i,
};

/** Joins spelled-out codes, "N W 4 4 7 1 9" to "NW44719". */
const unspell = (t: string) => t
  .replace(/\b[A-Za-z0-9](?:[\s\-,]+[A-Za-z0-9]\b)+/g, (run) => run.replace(/[\s\-,]+/g, ''))
  .replace(/\b(?!ID |NO )([A-Z]{1,5}) (?=\d{3})/g, '$1');
const REFERENCE = /\b(?:reference|confirmation|ticket|case|complaint|cancellation|docket|booking|request|incident)\b(?:\s+(?:number|code|id|reference))?[^.?!]{0,24}?\b([A-Z]{0,5}-?\d[A-Z0-9\-]{2,18})\b/gi;

/** The last reference number the business gave. Callers pass only what the business said. */
export function findReference(lines: string[]): string | null {
  let found: string | null = null;
  for (const l of lines) for (const m of unspell(spokenDigits(l)).matchAll(REFERENCE)) found = m[1]!.toUpperCase();
  return found;
}
