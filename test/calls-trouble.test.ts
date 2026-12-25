import { describe, expect, it } from 'vitest';
import { Business, SHOP, USER, ask, finished, reaches, said, user, withWorld } from './helpers.js';

const HOLD = 'Please hold for the next available agent.';
describe.concurrent('what goes wrong', () => {
  it('calls back when the line drops on hold, then gives up after the last attempt', () => withWorld({ MAX_ATTEMPTS: '2' }, async (w) => {
    w.net.book[SHOP] = { answer: new Business(async (b) => { await b.say(HOLD); await b.wait(20_000); b.hangup(); }) };
    const e = await finished(w, (await ask(w, 'Complain about a faulty kettle, call 212 555 0123.')).id);
    expect(e).toMatchObject({ outcome: 'line_dropped', status: 'failed', attempts: 2 });
    expect(w.net.texts.some((t) => /calling them back now/.test(t.body))).toBe(true);
  }));

  it('hangs up when the hold passes its limit', () => withWorld({ MAX_HOLD_MINUTES: '1' }, async (w) => {
    w.net.book[SHOP] = { answer: new Business(async (b) => { for (;;) { await b.say(HOLD); await b.wait(15_000); } }) };
    const e = await finished(w, (await ask(w, 'Complain about a faulty kettle, call 212 555 0123.')).id);
    expect(e.outcome).toBe('hold_limit');
    expect(w.net.lines.get(e.runtime.targetCallSid!)!.over).toBe(true);
  }));

  it('picks up where it was after its socket is cut on hold', () => withWorld({}, async (w) => {
    w.net.book[USER] = { answer: user() };
    w.net.book[SHOP] = { answer: new Business(async (b) => { await b.say(HOLD); await b.wait(25_000); await b.say('Hello, this is Dana speaking. How can I help you?'); await b.hears(/account holder/); await b.wait(1_000); b.hangup(); }) };
    const run = await ask(w, 'Complain about a faulty kettle, call 212 555 0123.');
    const held = await reaches(w, run.id, 'on_hold');
    w.net.lines.get(held.runtime.targetCallSid!)!.dropSocket();
    const e = await finished(w, run.id);
    expect(e.outcome).toBe('connected');
    expect(await said(w, e.id, 'event')).toContain('Listening again');
  }));

  it('survives a restart of the whole service on hold', () => withWorld({}, async (w) => {
    w.net.book[USER] = { answer: user() };
    w.net.book[SHOP] = { answer: new Business(async (b) => { await b.say(HOLD); await b.wait(40_000); await b.say('Hello, this is Dana speaking. How can I help you?'); await b.hears(/account holder/); await b.wait(1_000); b.hangup(); }) };
    const run = await ask(w, 'Complain about a faulty kettle, call 212 555 0123.');
    await reaches(w, run.id, 'on_hold');
    await w.restart();
    const e = await finished(w, run.id);
    expect(e.outcome).toBe('connected');
  }));

  it('stops at once when told to', () => withWorld({}, async (w) => {
    w.net.book[SHOP] = { answer: new Business(async (b) => { await b.say(HOLD); await b.wait(600_000); }) };
    const run = await ask(w, 'Complain about a faulty kettle, call 212 555 0123.');
    await reaches(w, run.id, 'on_hold');
    await w.sb.kill(run.id, 'operator');
    const e = await finished(w, run.id);
    expect(e).toMatchObject({ status: 'abandoned', outcome: 'abandoned' });
    expect(w.net.lines.get(e.runtime.targetCallSid!)!.over).toBe(true);
  }));

  it('does not take the tail of a menu it already answered for a new one', () => withWorld({}, async (w) => {
    w.net.book[SHOP] = { answer: new Business(async (b) => {
      await b.say('For sales, press 1.', 'To cancel your service, press 3.');
      await b.wait(4_000);
      await b.say('To hear these options again, press 9.', 'To return to the main menu, press star.');
      await b.wait(4_000);
      await b.say('Please hold while we connect you to the next available advisor.');
      await b.wait(15_000);
    }) };
    const e = await ask(w, 'Cancel my plan, call 212 555 0123.');
    await reaches(w, e.id, 'on_hold');
    expect((await w.repo.errand(e.id))!.runtime.steps!.map((s) => s.digit)).toEqual(['3']);
    await w.sb.kill(e.id, 'operator');
    await finished(w, e.id);
  }));
  it('holds when told to, instead of pressing a key it is unsure of', () => withWorld({}, async (w) => {
    w.net.book[SHOP] = { answer: new Business(async (b) => {
      await b.say('For our opening times, press 1.', 'For our address, press 2.', 'Or please hold for the next available advisor.');
      await b.wait(20_000);
    }) };
    const e = await ask(w, 'Cancel my plan, call 212 555 0123.');
    await reaches(w, e.id, 'on_hold');
    expect((await w.repo.errand(e.id))!.runtime.steps ?? []).toEqual([]);
    await w.sb.kill(e.id, 'operator');
    await finished(w, e.id);
  }));
});
