import type { Config } from '../config.js';
import type { Outcome } from './types.js';
import { localHours } from './phone.js';

/**
 * Numbers this product must never call: emergency, crisis, medical emergency, government identity.
 * Short codes such as 911, 112 or 1947 cannot be written in E.164, so requiring E.164 already
 * excludes them. SHORT_CODES exists to say so out loud when someone asks for one.
 */
export const SHORT_CODES = new Set([
  '911', '112', '999', '000', '111', '110', '119', '988', '311', '100', '101', '102', '108', '1091', '1098', '1930', '1947', '139', '14567',
]);
export const NEVER_CALL: Record<string, string> = {
  '+18002738255': 'a crisis line',
  '+18002221222': 'a poison control line',
  '+18007721213': 'a government identity service',
  '+18008291040': 'a government tax line',
  '+18003001947': 'a government identity service',
  '+9118003001947': 'a government identity service',
};

export type Verdict = { ok: true } | { ok: false; outcome: Outcome; say: string };
const no = (outcome: Outcome, say: string): Verdict => ({ ok: false, outcome, say });

export interface PolicyFacts {
  target: string;
  now: Date;
  blockedReason: string | null;
  userBlocked: boolean;
  userActive: number;
  totalActive: number;
  userSpentCents: number;
  userCapCents: number;
  totalSpentCents: number;
}

export async function mayCall(cfg: Config, f: PolicyFacts): Promise<Verdict> {
  if (f.userBlocked) return no('not_allowed', 'This phone number is blocked from placing calls.');
  if (NEVER_CALL[f.target]) return no('not_allowed', `That number is ${NEVER_CALL[f.target]}. Please call it yourself, directly. I never stand between a person and those lines.`);
  if (f.blockedReason) return no('not_allowed', 'That business has asked not to be called by assistants, so I cannot call it.');
  if (f.target === cfg.MAIN_NUMBER) return no('not_allowed', 'That is my own number.');
  const practice = f.target === cfg.MOCK_NUMBER;
  if (!practice && !cfg.OPEN_DIALING && !cfg.ALLOWED_TARGETS.includes(f.target)) {
    return no('not_allowed', cfg.MOCK_NUMBER
      ? `On this public demo I can only call the practice business, Northwind Broadband${cfg.ALLOWED_TARGETS.length ? ', and a few that have agreed to it' : ''}. Say practice line, and I will call them.`
      : 'I am not set up to call that number yet.');
  }
  if (f.userActive >= 1) return no('not_allowed', 'I am already on a call for you. Say cancel if you want me to stop it first.');
  if (f.totalActive >= cfg.MAX_CONCURRENT_CALLS) return no('not_allowed', 'All my lines are busy right now. Please try again in a few minutes.');
  if (f.userSpentCents >= f.userCapCents) return no('spend_cap', 'You have used up today\'s calling allowance. It resets tomorrow.');
  if (f.totalSpentCents >= cfg.GLOBAL_DAILY_CAP_CENTS) return no('spend_cap', 'I have reached today\'s calling limit for everyone. Please try again tomorrow.');
  if (!practice) {
    const hours = await localHours(f.target, f.now);
    // Unknown timezone is allowed: refusing would block countries we simply have no data for.
    // A toll-free number spans many zones, so it is enough that it is daytime in one of them.
    if (hours.length && !hours.some((h) => h >= cfg.CALL_WINDOW_START && h < cfg.CALL_WINDOW_END)) {
      return no('outside_hours', 'It is outside normal hours where that number is. I have saved the errand, and you can start it again from your report page.');
    }
  }
  return { ok: true };
}

/** Recording needs the operator's switch on, a prefix that allows it, and nobody objecting. */
export function mayRecord(cfg: Config, target: string, refused: boolean | undefined): boolean {
  return cfg.RECORDING && !refused && !cfg.RECORDING_OFF_PREFIXES.some((p) => target.startsWith(p));
}
