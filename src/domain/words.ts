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
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} seconds`;
  if (seconds < 300) {
    const [m, s] = [Math.floor(seconds / 60), Math.round(seconds % 60)];
    return `${m} minute${m === 1 ? '' : 's'}${s ? ` ${s} seconds` : ''}`;
  }
  const m = Math.round(seconds / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}
export const clockTime = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** How long a sentence takes to speak, in ms. Used to know when the line is quiet again. */
export const speechMs = (text: string): number => 400 + text.split(/\s+/).filter(Boolean).length * 380;

/** The default sentence given to a representative when no model wrote a better one. */
export function plainHandoffLine(b: Pick<Brief, 'need' | 'preferredOutcome'>): string {
  const wants = `They would like to ${toThem(b.need).replace(/^(?:to|please)\s+/i, '').replace(/[.\s]+$/, '')}`;
  return `${wants}${b.preferredOutcome ? `, and to ask about ${toThem(b.preferredOutcome).replace(/^(?:the|a)\s+/i, 'the ')}` : ''}.`;
}
