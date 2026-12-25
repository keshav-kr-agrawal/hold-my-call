import { describe, expect, it } from 'vitest';
import { Business, SHOP, ask, finished, withWorld } from './helpers.js';

describe.concurrent('calls that lead nowhere', () => {
  it.each([
    ['busy', 'no_answer'], ['no-answer', 'no_answer'],
  ] as const)('reports a line that is %s', (fails, outcome) => withWorld({ SMS: 'false' }, async (w) => {
    w.net.book[SHOP] = { fails };
    const e = await finished(w, (await ask(w, 'Complain about a faulty kettle, call 212 555 0123.')).id);
    expect(e.outcome).toBe(outcome);
    expect(w.net.texts).toHaveLength(0);
  }));

  it.each([
    ['Our offices are currently closed. Please call back during normal business hours.', 'closed'],
    ['You have reached the voicemail of Acme. Please leave a message after the tone.', 'voicemail'],
  ])('recognises "%s"', (line, outcome) => withWorld({}, async (w) => {
    w.net.book[SHOP] = { answer: new Business(async (b) => { await b.say(line); await b.wait(60_000); }) };
    const e = await finished(w, (await ask(w, 'Complain about a faulty kettle, call 212 555 0123.')).id);
    expect(e.outcome).toBe(outcome);
  }));

  it('gives up on a menu that only loops', () => withWorld({}, async (w) => {
    w.net.book[SHOP] = { answer: new Business(async (b) => { for (;;) { await b.say('For opening hours, press 1.', 'For our address, press 2.'); await b.key(); } }) };
    const e = await finished(w, (await ask(w, 'Complain about a faulty kettle, call 212 555 0123.')).id);
    expect(e.outcome).toBe('menu_failed');
  }));

  it('still finishes when text messages do not go out', () => withWorld({}, async (w) => {
    w.net.smsWorks = false;
    w.net.book[SHOP] = { fails: 'busy' };
    const e = await finished(w, (await ask(w, 'Complain about a faulty kettle, call 212 555 0123.')).id);
    expect(e.outcome).toBe('no_answer');
    expect((await w.repo.ledger(e.id)).map((r: any) => r.kind)).not.toContain('sms');
  }));
});
