import { spokenDigits } from '../domain/phone.js';
import { onDay, partsIn, type Day } from '../domain/days.js';

/** Something the business said it would do. The words are theirs. The date is worked out from them, never guessed by a model. */
export interface Said { quote: string; who: string | null; at: Date; due: Date; /** False when they gave no date, and the due date is only when to ask. */ dated: boolean }

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen'];
const count = (w: string): number => {
  const t = w.toLowerCase();
  if (/^\d+$/.test(t)) return Number(t);
  if (/^an?$/.test(t)) return 1;
  if (/couple/.test(t)) return 2;
  if (/few/.test(t)) return 3;
  return ONES.indexOf(t);
};
const N = `\\d{1,3}|${ONES.slice(1).join('|')}|an?(?: couple(?: of)?| few)?|the next few`;
const SPAN = new RegExp(`\\b(for |last |past |every |previous |after )?(?:the )?(?:next )?(${N})(?:\\s*(?:to|or|-|–)\\s*(${N}))?[\\s-]+(working |business )?(hour|day|week|month)s?\\b(?! ago)`, 'gi');
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WEEKDAY = new RegExp(`\\b(next |this )?(${WEEKDAYS.join('|')})\\b`, 'gi');
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_DAY = new RegExp(`\\b(${MONTHS.join('|')}) (?:the )?(\\d{1,2})(?:st|nd|rd|th)?\\b|\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${MONTHS.join('|')})\\b|\\bthe (\\d{1,2})(?:st|nd|rd|th)\\b`, 'gi');

const add = (d: Day, n: number): Day => partsIn(new Date(Date.UTC(d.y, d.m - 1, d.d + n, 12)), 'UTC');
const addWorking = (d: Day, n: number): Day => { let x = d; while (n > 0) { x = add(x, 1); if (x.w !== 0 && x.w !== 6) n--; } return x; };
const monthEnd = (y: number, m: number): Day => partsIn(new Date(Date.UTC(y, m, 0, 12)), 'UTC');

/** "$45 a month" and "a 24 month plan" are not deadlines. */
const PRICE = /(?:[$£€₹]\s?[\d.,]*\d|\b\d[\d.,]*(?: (?:dollars|pounds|euros|rupees|cents))?|\b(?:dollars|pounds|euros|rupees|cents)) (?:a|per|each|every) (?:hour|day|week|month)\b/g;
const LENGTH = new RegExp(`\\b(?:${N})[\\s-]+(?:hour|day|week|month)s?[\\s-]+(?:plan|contract|term|deal|offer|subscription|guarantee|warranty|trial|agreement|free|discount|credit|(?:at|of) (?:half|no|free|zero))\\b`, 'g');

/**
 * The moment a spoken deadline runs out, where the customer lives. When a sentence can be read two ways this takes
 * the later one: asking a day late is better than accusing someone a day early.
 */
export function dueFrom(sentence: string, at: Date, zone: string): Date | null {
  const today = partsIn(at, zone);
  const t = sentence.toLowerCase().replace(PRICE, ' ').replace(LENGTH, ' ');
  const found: Date[] = [];
  const by = (d: Day) => found.push(onDay(d, zone));

  for (const m of t.matchAll(SPAN)) {
    if (m[1]) continue;
    const n = Math.max(count(m[2]!), m[3] ? count(m[3]) : 0);
    if (n < 1) continue;
    if (m[5] === 'hour') found.push(new Date(at.getTime() + n * 3_600_000));
    else if (m[4]) by(addWorking(today, n * (m[5] === 'week' ? 5 : 1)));
    else if (m[5] === 'month') { const last = monthEnd(today.y, today.m + n); by({ ...last, d: Math.min(today.d, last.d) }); }
    else by(add(today, n * (m[5] === 'week' ? 7 : 1)));
  }
  if (/\b(?:end of|last day of|by) (?:the|this) month\b|\bthis month\b/.test(t)) by(monthEnd(today.y, today.m));
  if (/\bnext month\b/.test(t)) by(monthEnd(today.y, today.m + 1));
  if (/\bnext week\b/.test(t)) by(add(today, today.w === 0 ? 7 : 14 - today.w));
  else if (/\bthis week\b|\bend of the week\b/.test(t)) by(add(today, today.w === 0 ? 0 : 7 - today.w));
  if (/\btomorrow\b/.test(t)) by(add(today, 1));
  else if (/\b(?:today|tonight|this (?:morning|afternoon|evening)|(?:end|close) of (?:the )?(?:day|business|play))\b/.test(t) && !found.length) by(today);
  for (const m of t.matchAll(WEEKDAY)) {
    let ahead = (WEEKDAYS.indexOf(m[2]!) - today.w + 7) % 7 || (m[1] === 'this ' ? 0 : 7);
    // "Next Thursday" said on a Monday means either one. Take the later.
    if (m[1] === 'next ' && ahead < 7) ahead += 7;
    by(add(today, ahead));
  }
  for (const m of spokenOrdinals(t).matchAll(MONTH_DAY)) {
    const day = Number(m[2] ?? m[3] ?? m[5]);
    const name = m[1] ?? m[4];
    let month = name ? MONTHS.indexOf(name) + 1 : today.d >= day ? today.m + 1 : today.m;
    let y = today.y;
    if (month > 12) { month = 1; y++; }
    if (name && (month < today.m || (month === today.m && day < today.d))) y++;
    if (day >= 1 && day <= monthEnd(y, month).d) by({ y, m: month, d: day, w: 0 });
  }
  return found.length ? new Date(Math.max(...found.map((d) => d.getTime()))) : null;
}
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];
const spokenOrdinals = (t: string) => t
  .replace(/\b(twenty|thirty)[ -](\w+)\b/g, (all, ten: string, one: string) => { const i = ORDINALS.indexOf(one); return i >= 0 && i < 9 ? `${(ten === 'twenty' ? 20 : 30) + i + 1}th` : all; })
  .replace(new RegExp(`\\b(${ORDINALS.join('|')}|thirtieth)\\b`, 'g'), (w) => `${w === 'thirtieth' ? 30 : ORDINALS.indexOf(w) + 1}th`);

/** They will do it, it is arranged, or it takes effect. */
const COMMITS = /\b(?:will|shall|(?:is|are|am|'m|'re) going to|should (?:be|reach|arrive|have|receive|get|see|hear)|(?:have|has) (?:\w+ )?(?:booked|arranged|scheduled|set|put|released|sent|raised|issued)|is (?:booked|scheduled|arranged))\b|\w'(?:ll|ve (?:\w+ )?(?:booked|arranged|scheduled|set|put|released|sent|raised|issued))\b/i;
/** Questions, conditions, offers, and things the customer has to do. */
const NOT_THEIRS = /\?|\b(?:if you|unless|would you|could you|can you|you must|please|(?:you|you'll|you will) (?:need|have) to|you(?:'ll| will) be (?:charged|billed)|might|could|offer you|we (?:open|close)|opening hours)\b/i;
const CONTACT_YOU = /\b(?:call|ring|phone|email|text|contact|update) (?:you|them)\b|\bget back to (?:you|them)\b|\bbe in touch\b|\blet (?:you|them) know\b|\bcall(?:ing)? (?:you )?back\b|\byou(?:'ll| will) (?:hear from|get a call|receive a call)\b/i;
/** They said it will not happen. "It will not take longer than five days" still promises something. */
const REFUSES = /\b(?:(?:will|shall|is|are|am) not|cannot|never|no longer|unable to)\b|(?:won|can|isn|aren|shan)'t\b/i;
const refuses = (s: string) => REFUSES.test(s.replace(/(?:not|n't) (?:take|be) (?:any )?(?:more|longer|later) than/gi, ''));
/** Talk about this very call, not about later. */
const RIGHT_NOW = /\b(?:hold|wait|moment|second|minute|on the line|transfer|put you through|connect)\b/i;
const NAMED = /\b(?:this is|my name is|my name's|you're (?:speaking|talking) (?:to|with)|you are (?:speaking|talking) (?:to|with)) ([A-Z][a-z]{1,14})\b/g;

export function readPromise(sentence: string, at: Date, zone: string): { due: Date; dated: boolean } | null {
  const s = sentence.replace(/’/g, "'");
  if (!COMMITS.test(s) || NOT_THEIRS.test(s) || refuses(s)) return null;
  const due = dueFrom(s, at, zone);
  if (due) return { due, dated: true };
  // "Someone will call you back" is the promise most often broken, and the one that never has a date.
  if (CONTACT_YOU.test(s) && !RIGHT_NOW.test(s)) return { due: onDay(add(partsIn(at, zone), 3), zone), dated: false };
  return null;
}

const tidy = (s: string) => s.trim().replace(/^(?:(?:okay|ok|so|and|right|well|lovely|great|perfect|no problem|of course|all right)[,\s]+)+(?=\w)/i, '').replace(/\s+/g, ' ');
const letters = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** What the business committed to, from its own lines after a person answered. `picked` are sentences a model chose: each must really have been said. */
export function findPromises(lines: { at: Date; text: string }[], zone: string, picked: string[] = []): Said[] {
  const out: Said[] = [];
  let who: string | null = null;
  for (const l of lines) {
    for (const m of l.text.matchAll(NAMED)) who = m[1]!;
    for (const raw of l.text.match(/[^.?!]+[.?!]*/g) ?? []) {
      const quote = tidy(raw);
      if (quote.length < 12 || quote.length > 260) continue;
      const wanted = picked.some((p) => letters(p).length > 10 && letters(p) === letters(raw));
      const p = readPromise(quote, l.at, zone) ?? (wanted && !quote.includes('?') && !refuses(quote) ? { due: dueFrom(quote, l.at, zone) ?? onDay(add(partsIn(l.at, zone), 3), zone), dated: !!dueFrom(quote, l.at, zone) } : null);
      if (!p) continue;
      // Saying it twice is one promise.
      if (out.some((o) => o.dated === p.dated && (!p.dated || Math.abs(o.due.getTime() - p.due.getTime()) < 2 * 3_600_000))) continue;
      out.push({ quote: /^[a-z]/.test(quote) ? quote[0]!.toUpperCase() + quote.slice(1) : quote, who, at: l.at, ...p });
    }
  }
  return out.slice(0, 4);
}

/** What a voicemail greeting says and a person does not. */
export const isVoicemail = (text: string) => /\b(?:leave (?:me |us )?(?:a|your) (?:message|name)|after the (?:tone|beep)|voice ?mail|(?:can't|cannot|can not|unable to) (?:come to|take|get to|answer)|(?:have|you've) reached|not available)\b/i.test(text.replace(/’/g, "'"));

export type Answer = 'yes' | 'no' | 'later' | 'stop' | 'hello' | 'unclear';
/** What someone means when asked whether it happened, or whether now is a good time. */
export function readAnswer(text: string): Answer {
  const t = spokenDigits(text).toLowerCase().replace(/’/g, "'").replace(/[.!,]+/g, ' ').trim();
  if (/\b(?:stop (?:calling|ringing|asking)|(?:don't|do not|never) (?:call|ring|ask)|leave it|forget (?:it|about it)|never ?mind|not interested)\b/.test(t)) return 'stop';
  if (/\b(?:busy|bad time|not (?:a good time|now|right now)|later|(?:call|ring|ask|try) (?:me )?(?:again |back )?(?:tomorrow|another)|in a meeting|driving)\b/.test(t)) return 'later';
  if (/\b(?:(?:don't|do not) know|not sure|(?:haven't|have not) (?:checked|looked|had (?:a chance|time))|(?:have|need|let me) (?:to )?(?:check|look))\b/.test(t)) return 'later';
  // "No problem" is a yes. After that, any "not" is a no: a promise must never be marked as kept by mistake.
  const u = t.replace(/\b(?:no|not a) (?:problem|worries|bother)\b|\bwhy not\b/g, 'yes');
  if (/\b(?:no|nope|nah|not|nothing|none|never|cannot|still waiting)\b|n't\b/.test(u)) return 'no';
  if (/\b(?:yes|yeah|yep|yup|sure|ok|okay|go ahead|please do|do it|it (?:did|has|came|arrived|worked)|came|arrived|sorted|received|got it|all done|fine|go on)\b/.test(u)) return 'yes';
  if (/^(?:hello|hi|hey|who(?:'s| is) (?:this|that|calling)|speaking|yes who|\W)+\??$/.test(t)) return 'hello';
  return 'unclear';
}
