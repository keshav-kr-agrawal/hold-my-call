import type { Config } from '../config.js';
import type { Vault } from '../crypto.js';
import { el, relay, twiml } from '../telephony/twiml.js';
import type { Department } from './rep.js';

/**
 * Northwind Broadband: a fictional business with a two-level menu, hold music, and a person at
 * the end. It runs on a second Twilio number, so the agent works it through the real phone
 * network and nobody's call centre is used for practice.
 */
const NODES: Record<string, { say: string; go: Record<string, string> }> = {
  main: {
    say: 'Thank you for calling Northwind Broadband. Please listen carefully, as our options have changed. For sales and new customers, press 1. For billing and payments, press 2. To report a fault, press 3. To change or cancel your service, press 4. To hear these options again, press 9.',
    go: { 1: 'hold:sales', 2: 'billing', 3: 'faults', 4: 'changes', 9: 'main', 0: 'hold:billing' },
  },
  billing: {
    say: 'You have reached billing. To hear your balance, press 1. To ask about a refund or dispute a charge, press 2. For all other billing questions, press 3. To return to the main menu, press star.',
    go: { 1: 'balance', 2: 'hold:billing', 3: 'hold:billing', '*': 'main', 0: 'hold:billing' },
  },
  faults: {
    say: 'To check for outages in your area, press 1. To speak to a technician about a fault, press 2. To return to the main menu, press star.',
    go: { 1: 'outages', 2: 'hold:repairs', '*': 'main', 0: 'hold:repairs' },
  },
  changes: {
    say: 'To upgrade your plan, press 1. If you are moving home, press 2. To cancel your service, press 3. To return to the main menu, press star.',
    go: { 1: 'hold:sales', 2: 'hold:sales', 3: 'hold:retention', '*': 'main', 0: 'hold:retention' },
  },
  balance: { say: 'Balances are available on our website. Returning you to the previous menu.', go: {} },
  outages: { say: 'There are no known outages in your area. Returning you to the main menu.', go: {} },
};
const BACK: Record<string, string> = { balance: 'billing', outages: 'main' };
const VOICE = 'Polly.Matthew-Neural';
/** Seconds of one pass of assets/hold.mp3. */
export const CLIP_SECONDS = 15;

export function businessTwiml(cfg: Config, vault: Vault, query: { node?: string; part?: string; tries?: string }, digit?: string): string {
  const at = (q: string) => `${cfg.PUBLIC_URL}/mock/voice?${q}`;
  const say = (t: string) => el('Say', { voice: VOICE }, t);
  let id = query.node ?? 'main';
  const tries = Number(query.tries ?? 0);

  if (digit !== undefined) {
    const next = NODES[id]?.go[digit];
    if (!next) {
      if (tries >= 3) return twiml(say('Sorry you are having trouble. Goodbye.'), el('Hangup'));
      return twiml(say('Sorry, that is not a valid option.'), el('Redirect', {}, at(`node=${id}&tries=${tries + 1}`)));
    }
    id = next;
  }
  if (id.startsWith('hold:')) return hold(id.slice(5) as Department, Number(query.part ?? 0));

  const node = NODES[id] ?? NODES.main!;
  if (BACK[id]) return twiml(say(node.say), el('Redirect', {}, at(`node=${BACK[id]}`)));
  if (tries >= 3) return twiml(say('We did not receive a response. Goodbye.'), el('Hangup'));
  return twiml(
    el('Gather', { numDigits: 1, timeout: 6, action: at(`node=${id}&tries=${tries}`), method: 'POST' }, say(node.say)),
    el('Redirect', {}, at(`node=${id}&tries=${tries + 1}`)));

  function hold(dept: Department, part: number): string {
    const parts = Math.max(1, Math.round(cfg.MOCK_HOLD_SECONDS / (CLIP_SECONDS + 6)));
    const music = el('Play', {}, `${cfg.PUBLIC_URL}/assets/hold.mp3`);
    if (part < parts) {
      const tape = part === 0 ? 'Please hold while we connect you to the next available advisor. Calls may be recorded for training and quality purposes.'
        : part % 2 ? 'Thank you for your patience. Your call is important to us and will be answered in the order it was received.'
        : 'Did you know you can manage your account on our website? If you would like to take part in a short survey after this call, press 1.';
      return twiml(say(tape), music, el('Redirect', {}, at(`node=hold:${dept}&part=${part + 1}`)));
    }
    if (cfg.MOCK_REP_NUMBER) return twiml(el('Dial', { callerId: cfg.MOCK_NUMBER, timeout: 30 }, el('Number', {}, cfg.MOCK_REP_NUMBER)));
    return twiml(relay({
      socket: `${cfg.PUBLIC_URL.replace(/^http/, 'ws')}/ws/rep`, action: `${cfg.PUBLIC_URL}/mock/done`,
      params: { dept, sig: vault.sign(`rep:${dept}`) }, partials: true, turnDetection: true,
      // A different voice from the agent, so listeners can tell them apart.
      voiceProvider: 'Amazon', voice: 'Ruth-Neural',
    }));
  }
}
