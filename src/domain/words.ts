import { breaksRule, mayTell } from './rules.js';
import type { Brief } from './types.js';

const swap = (text: string, map: Record<string, string>): string =>
  text.replace(/\b(i am|i'm|i've|i'll|i'd|i have|myself|mine|my|me|i|we|our|us)\b/gi, (m) => map[m.toLowerCase()] ?? m);

/** "cancel my broadband" to "cancel your broadband", for reading a brief back to its owner. */
export const toYou = (t: string) => swap(t, {
  "i am": 'you are', "i'm": 'you are', "i've": 'you have', "i'll": 'you will', "i'd": 'you would', 'i have': 'you have',
  myself: 'yourself', mine: 'yours', my: 'your', me: 'you', i: 'you', we: 'you', our: 'your', us: 'you',
});
/** "cancel my broadband" to "cancel their broadband", for telling a representative. */
export const toThem = (t: string) => swap(t, {
  "i am": 'they are', "i'm": 'they are', "i've": 'they have', "i'll": 'they will', "i'd": 'they would', 'i have': 'they have',
  myself: 'themselves', mine: 'theirs', my: 'their', me: 'them', i: 'they', we: 'they', our: 'their', us: 'them',
});

export const sentence = (t: string): string => {
  const s = t.trim().replace(/\s+/g, ' ').replace(/[\s,;.]+$/, '');
  return s ? `${s[0]!.toUpperCase()}${s.slice(1)}.` : '';
};
export const join = (items: string[], word = 'and'): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${word} ${items.at(-1)}`;

export function minutes(seconds: number): string {
  if (Math.round(seconds) <= 60) return `${Math.max(1, Math.round(seconds))} seconds`;
  if (seconds < 300) {
    const [m, s] = [Math.floor(Math.round(seconds) / 60), Math.round(seconds) % 60];
    return `${m} minute${m === 1 ? '' : 's'}${s ? ` ${s} second${s === 1 ? '' : 's'}` : ''}`;
  }
  const m = Math.round(seconds / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}
export const clockTime = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** How long a sentence takes to speak, in ms. Used to know when the line is quiet again. */
export const speechMs = (text: string): number => 400 + text.split(/\s+/).filter(Boolean).length * 380;

/**
 * What someone typed or said, as words that follow "to": "I want to cancel my broadband" to "cancel my broadband",
 * "why did my bill go up?" to "know why did my bill go up". People do not all write in the same shape.
 */
export function asErrand(need: string): string {
  const t = need.trim().replace(/\s+/g, ' ').replace(/[\s.?!]+$/, '')
    .replace(/^(?:(?:hi|hello|please|so|to|just)[\s,]+)*/i, '')
    .replace(/^(?:i(?:'d| would) (?:really )?like(?: you)? to|i(?:'m| am) (?:calling|trying|looking) to|i (?:want|need|have)(?: you)? to|(?:can|could|would) you(?: please)?|help me(?: to)?)\s+/i, '');
  const s = /^[A-Z][a-z]/.test(t) ? t[0]!.toLowerCase() + t.slice(1) : t;
  if (/^(?:why|what|when|where|how|who|which|whether|if)\b/i.test(s)) return `know ${s}`;
  if (/^(?:i want|i need|i'd like)\b/i.test(s)) return `get ${s.replace(/^\S+(?: (?:want|need|like))?\s+/i, '')}`;
  // A statement, not a request: "my bill went up".
  if (/^(?:i|i'm|i've|my|our|we|the|a|an|there|they|it|this|that)\b/i.test(s)) return `talk about this: ${s}`;
  return s;
}

/**
 * What the next person hears when the last one's promise was not kept. Their colleague's own words, not a summary,
 * so nobody has to start again or argue about what was said.
 */
export function brokenPromiseLine(p: { who: string | null; day: string; quote: string }, reference: string | null, times: number): string {
  return [`On ${p.day}, ${p.who ? `${p.who} on your team` : 'a colleague of yours'} told them, and I quote: "${p.quote.replace(/[.\s]+$/, '')}." That has not happened.`,
    times > 1 ? `It is the ${['second', 'third', 'fourth', 'fifth'][times - 2] ?? 'latest'} date they have been given.` : '',
    reference ? `The reference is ${reference}.` : ''].filter(Boolean).join(' ');
}

/** The default sentence given to a representative when no model wrote a better one. */
export function plainHandoffLine(b: Pick<Brief, 'need' | 'preferredOutcome'> & { forbidden?: string[] }): string {
  const rules = b.forbidden ?? [];
  const need = mayTell(b.need, rules);
  const about = b.preferredOutcome && !breaksRule(b.preferredOutcome, rules) ? b.preferredOutcome : null;
  const wants = need ? `They would like to ${toThem(asErrand(need))}` : 'They would like to talk to you about their account';
  return `${wants}${about ? `, and to ask about ${toThem(about).replace(/^(?:the|a)\s+/i, 'the ')}` : ''}.`;
}
