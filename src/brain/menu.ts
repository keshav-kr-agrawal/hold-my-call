import type { Brief, Intent, MenuOption } from '../domain/types.js';
import { plain, similar } from './listen.js';

/** Words in a menu option that suggest it serves an intent, with how strongly. */
const INTENT_WORDS: Record<Intent, Record<string, number>> = {
  cancel: { cancel: 3, cancellation: 3, cancellations: 3, close: 2, closing: 2, disconnect: 2.5, terminate: 2.5, end: 1.5, leave: 2, leaving: 2.5, change: 1.2, changes: 1.2, retention: 2.5, account: 0.6, existing: 0.6, moving: 0.4 },
  chase: { refund: 3, refunds: 3, dispute: 2, claim: 2, claims: 2, order: 1.6, orders: 1.6, delivery: 1.6, payment: 1.6, payments: 1.6, billing: 1.8, status: 1.8, track: 1.8, chase: 3, settlement: 2, existing: 0.7 },
  book: { book: 3, booking: 3, bookings: 3, appointment: 3, appointments: 3, schedule: 2.5, reservation: 3, reservations: 3, visit: 1.5, reschedule: 2 },
  complain: { complaint: 3, complaints: 3, complain: 3, problem: 1.8, fault: 2, faults: 2, issue: 1.8, technical: 1.2, technician: 1.2, support: 1.2, dispute: 1.5, repair: 1.8 },
  ask_status: { status: 3, track: 2.5, tracking: 2.5, order: 1.6, application: 1.8, claim: 1.8, claims: 1.8, balance: 1.2, enquiry: 1.2, enquiries: 1.2, existing: 0.8, update: 1.2 },
  other: {},
};
const TOPICS: string[][] = [
  ['bill', 'bills', 'billing', 'invoice', 'charge', 'charges', 'charged', 'payment', 'payments', 'pay', 'paid', 'overcharged', 'refund', 'refunds'],
  ['broadband', 'internet', 'wifi', 'connection', 'router', 'line'],
  ['fault', 'faults', 'broken', 'technical', 'technician', 'repair', 'working', 'slow', 'outage', 'faulty', 'outages'],
  ['appointment', 'appointments', 'doctor', 'clinic', 'visit', 'booking'],
  ['claim', 'claims', 'insurance', 'policy'],
  ['order', 'orders', 'delivery', 'parcel', 'package', 'shipping', 'shipment'],
  ['cancel', 'cancellation', 'cancellations', 'leaving', 'close', 'disconnect'],
  ['card', 'cards'], ['loan', 'loans'], ['pension', 'pensions'], ['prescription', 'pharmacy', 'medicine'],
];
const FILLER = new Set('a an the to for of and or with my your their our i me you is it on in at about from that this please like would want need have them they called call speak talk by not any all do'.split(' '));
const PERSON = /\b(representative|agent|operator|advisor|adviser|someone|team member|person|customer (?:service|care|support)|all other|anything else|something else|other (?:enquiries|questions|options)|not listed)\b/i;
const DEAD_END = /\b(repeat|again|main menu|previous menu|go back|return to|new customers?|sales|upgrade|survey|español|spanish|hindi|website|address|opening hours|directions|fax)\b/i;

/** Options that only go back over the same ground. */
export const LEADS_NOWHERE = /\b(repeat|again|main menu|previous|go back|return to)\b/i;

export interface Choice {
  digit: string; label: string; confidence: number;
  by: 'rules' | 'model' | 'learned' | 'fallback';
}

const contentWords = (t: string) => plain(t).split(' ').filter((w) => w.length > 2 && !FILLER.has(w));

export function scoreOption(o: MenuOption, brief: Pick<Brief, 'intent' | 'need' | 'preferredOutcome'>): number {
  const label = new Set(plain(o.label).split(' '));
  let s = 0;
  for (const [w, weight] of Object.entries(INTENT_WORDS[brief.intent])) if (label.has(w)) s += weight;
  const need = contentWords(`${brief.need} ${brief.preferredOutcome ?? ''}`);
  for (const w of new Set(need)) if (label.has(w)) s += 1.2;
  for (const group of TOPICS) {
    const inNeed = group.some((w) => need.includes(w));
    if (inNeed && group.some((w) => label.has(w) && !need.includes(w))) s += 0.8;
  }
  if (PERSON.test(o.label)) s += 0.7;
  if (DEAD_END.test(o.label)) s -= 2;
  return s;
}

export function chooseByRules(options: MenuOption[], brief: Pick<Brief, 'intent' | 'need' | 'preferredOutcome'>, tried: Set<string>): Choice | null {
  const ranked = options
    .filter((o) => !tried.has(o.digit))
    .map((o) => ({ o, s: scoreOption(o, brief) }))
    .sort((a, b) => b.s - a.s);
  const [first, second] = ranked;
  if (!first || first.s <= 0) return null;
  const margin = first.s - Math.max(0, second?.s ?? 0);
  const confidence = Math.min(0.97, 0.3 + 0.13 * Math.min(3, first.s) + 0.16 * Math.min(2, margin));
  return { digit: first.o.digit, label: first.o.label, confidence, by: 'rules' };
}

/** When nothing fits: a person if one is offered, then zero, then whatever has not been tried. */
export function chooseFallback(options: MenuOption[], tried: Set<string>): Choice | null {
  const open = options.filter((o) => !tried.has(o.digit) && !/\b(repeat|again|main menu|previous|survey|español|spanish)\b/i.test(o.label));
  const person = open.find((o) => PERSON.test(o.label));
  if (person) return { ...person, confidence: 0.45, by: 'fallback' };
  if (!tried.has('0')) return { digit: '0', label: 'operator', confidence: 0.3, by: 'fallback' };
  const any = open[0];
  return any ? { ...any, confidence: 0.2, by: 'fallback' } : null;
}

export interface LearnedNode { transcript: string; digit: string; label: string }
export function recall(menuText: string, learned: LearnedNode[], tried: Set<string>): Choice | null {
  let best: { n: LearnedNode; s: number } | null = null;
  for (const n of learned) {
    const s = similar(n.transcript, menuText);
    if (s >= 0.8 && (!best || s > best.s)) best = { n, s };
  }
  if (!best || tried.has(best.n.digit)) return null;
  return { digit: best.n.digit, label: best.n.label, confidence: Math.min(0.98, best.s), by: 'learned' };
}

/** What to say to a machine that wants words instead of keys. */
export function spokenAnswer(brief: Pick<Brief, 'intent' | 'need'>, timesAsked: number): string {
  if (timesAsked >= 1) return 'Representative.';
  const words: Record<Intent, string> = {
    cancel: 'Cancel my service.', chase: 'Payment or refund status.', book: 'Book an appointment.',
    complain: 'Report a problem.', ask_status: 'Check a status.', other: 'Representative.',
  };
  return words[brief.intent];
}
