import { describe, expect, it } from 'vitest';
import { Actor, Business, SHOP, USER, ask, finished, said, user, withWorld } from './helpers.js';

const GREETING = 'Hello, Acme support, this is Dana speaking. How can I help you?';
describe.concurrent('what people do', () => {
  it('takes a callback number when the user does not pick up', () => withWorld({}, async (w) => {
    w.net.book[USER] = { fails: 'no-answer' };
    w.net.book[SHOP] = { answer: new Business(async (b) => {
      await b.say(GREETING);
      await b.hears(/direct number/);
      await b.say('Sure, they can ring me back on 212 555 0177, and the ticket number is 44718.');
      await b.hears(/Goodbye/);
    }) };
    const e = await finished(w, (await ask(w, 'Complain about a faulty kettle, call 212 555 0123.')).id);
    expect(e).toMatchObject({ outcome: 'user_unavailable', status: 'completed', reference: '44718' });
    expect((await w.repo.handoffs(e.id))[0]!.callback_number_taken).toBe('+12125550177');
    expect((await w.repo.report(e.id))!.summary).toContain('call back on +1 212 555 0177');
  }));

  it('treats the user\'s voicemail as not answering, and leaves the business off it', () => withWorld({}, async (w) => {
    const voicemail = new Actor([]);
    w.net.book[USER] = { answer: voicemail, amd: 'machine_start' };
    w.net.book[SHOP] = { answer: new Business(async (b) => { await b.say(GREETING); await b.hears(/direct number/); await b.say('No, just the main line.'); await b.wait(20_000); }) };
    const e = await finished(w, (await ask(w, 'Complain about a faulty kettle, call 212 555 0123.')).id);
    expect(['user_unavailable', 'connected']).toContain(e.outcome);
    expect(e.outcome).toBe('user_unavailable');
  }));

  it('goes back to waiting when it is transferred, and rings the user for the next person', () => withWorld({}, async (w) => {
    w.net.book[USER] = { answer: user(), ringMs: 22_000 }; // still ringing when the transfer comes
    w.net.book[SHOP] = { answer: new Business(async (b) => {
      await b.say(GREETING);
      await b.hears(/stay on the line/);
      await b.wait(2_000);
      await b.say('Let me transfer you to the right team.');
      await b.wait(20_000);
      await b.say('Hi, this is Lee in repairs, how can I help?');
      await b.hears(/account holder/);
      await b.wait(2_000); b.hangup();
    }) };
    const e = await finished(w, (await ask(w, 'Complain about a faulty kettle, call 212 555 0123.')).id);
    expect(e.outcome).toBe('connected');
    expect(await w.repo.handoffs(e.id)).toHaveLength(2);
    expect(await said(w, e.id, 'event')).toContain('transferring the call');
    expect(w.net.pauses).toEqual([true, false]); // Lee is not recorded before being told
  }));

  it('stops recording when asked, and says so', () => withWorld({}, async (w) => {
    w.net.book[USER] = { answer: user(), ringMs: 20_000 };
    w.net.book[SHOP] = { answer: new Business(async (b) => {
      await b.say(GREETING);
      await b.hears(/recorded/);
      await b.wait(2_000);
      await b.say('I do not want to be recorded.');
      await b.hears(/account holder/);
      await b.wait(1_000); b.hangup();
    }) };
    const e = await finished(w, (await ask(w, 'Complain about a faulty kettle, call 212 555 0123.')).id);
    expect(await said(w, e.id, 'agent')).toContain('The recording is off.');
    const sid = e.runtime.targetCallSid!;
    expect(w.net.recordingStopped(sid)).toBe(true);
  }));

  it('apologises, hangs up and never calls again when a business refuses assistants', () => withWorld({}, async (w) => {
    w.net.book[USER] = { answer: user(), ringMs: 25_000 };
    w.net.book[SHOP] = { answer: new Business(async (b) => { await b.say(GREETING); await b.hears(/automated assistant/); await b.say('We do not take calls from robots. Do not call us again.'); await b.hears(/will not call again/); await b.wait(5_000); }) };
    const e = await finished(w, (await ask(w, 'Complain about a faulty kettle, call 212 555 0123.')).id);
    expect(e.outcome).toBe('refused_by_business');
    expect(await w.repo.blocked(SHOP)).toBeTruthy();
    const brief = await w.repo.brief(e.briefId);
    const second = await w.sb.submit(brief, 'user');
    expect(second.verdict.ok).toBe(false);
    expect(w.net.lines.size).toBeGreaterThan(0);
  }));

  it('asks before ringing anyone when it is not sure it hears a person', () => withWorld({}, async (w) => {
    w.net.book[USER] = { answer: user() };
    w.net.book[SHOP] = { answer: new Business(async (b) => {
      await b.say('Please hold for the next available agent.');
      await b.wait(10_000);
      await b.say('Hello?');
      await b.hears(/someone on the line/);
      await b.say('Yes, I am here.');
      await b.hears(/account holder/);
      await b.wait(1_000); b.hangup();
    }) };
    const run = await ask(w, 'Complain about a faulty kettle, call 212 555 0123.');
    const e = await finished(w, run.id);
    expect(e.outcome).toBe('connected');
    expect(await said(w, e.id, 'agent')).toMatch(/Is there someone on the line\?[\s\S]*Thank you\./);
  }));
});
