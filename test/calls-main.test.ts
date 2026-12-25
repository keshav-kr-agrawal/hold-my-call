import { describe, expect, it } from 'vitest';
import { SHOP, USER, ask, finished, reaches, said, user, withWorld, Business } from './helpers.js';

describe.concurrent('the whole call', () => {
  it('works the menu, waits, and joins the user to a person', () => withWorld({}, async (w) => {
    w.net.book[USER] = { answer: user() };
    const e = await finished(w, (await ask(w, 'Cancel my broadband, do not accept an upgrade, and call the practice line.')).id);
    expect(e).toMatchObject({ status: 'completed', outcome: 'connected', attempts: 1 });
    const path = await w.repo.menuNodes(e.id);
    expect(path.map((n: any) => n.chosen_digit)).toEqual(['4', '3']);
    const agent = await said(w, e.id, 'agent');
    expect(agent).toMatch(/^Hello, I am an automated assistant/);
    expect(agent).toContain('This call is recorded.');
    expect(agent).toContain('cancel their broadband');
    expect(await said(w, e.id, 'user')).toContain('account holder');
    const report = (await w.until('the recording', async () => { const r = await w.repo.report(e.id); return r?.recording_url ? r : null; }))!;
    expect(report.hold_seconds).toBeGreaterThan(15);
    expect(report.recording_url).toBe(`/r/${e.token}/recording`);
    expect((await w.repo.ledger(e.id)).map((r: any) => r.kind)).toEqual(expect.arrayContaining(['voice', 'relay', 'transcription', 'recording', 'conference', 'amd', 'sms']));
    expect(e.spendCents).toBeGreaterThan(5);
    expect(w.net.texts.at(-1)!.body).toContain(e.token);
    expect(e.metrics.human_to_bridge_ms).toBeLessThan(5_000);
  }));

  it('uses the menu path it learned the second time, without waiting for the end of the menu', () => withWorld({}, async (w) => {
    w.net.book[USER] = { answer: user() };
    await finished(w, (await ask(w, 'Cancel my broadband on the practice line.')).id);
    const again = await finished(w, (await ask(w, 'Cancel my broadband on the practice line.')).id);
    const path = await w.repo.menuNodes(again.id);
    expect(path.map((n: any) => [n.chosen_digit, n.chosen_by])).toEqual([['4', 'learned'], ['3', 'learned']]);
    expect(again.outcome).toBe('connected');
  }));

  it('leaves the date of birth to the user', () => withWorld({}, async (w) => {
    w.net.book[USER] = { answer: user(), ringMs: 20_000 };
    const e = await finished(w, (await ask(w, 'Chase my refund for a billing dispute on the practice line.')).id);
    expect(await said(w, e.id, 'line')).toContain('date of birth');
    expect(await said(w, e.id, 'agent')).toContain('The account holder will give you their date of birth themselves');
    expect(e.outcome).toBe('connected');
  }));

  it('brings the user in when a machine asks for something only they know', () => withWorld({}, async (w) => {
    const phone = user();
    w.net.book[USER] = { answer: phone };
    const shop = new Business(async (b) => {
      await b.say('Welcome to Acme Bank.', 'Please enter your date of birth, followed by the pound key.');
      await b.hears(/account holder/).catch(() => {});
    });
    w.net.book[SHOP] = { answer: shop };
    const run = await ask(w, 'Check the status of my application, call 212 555 0123.');
    await reaches(w, run.id, 'connected');
    expect(phone.heard[0]).toContain('is asking for your date of birth');
    phone.line!.hangup();
    const e = await finished(w, run.id);
    expect(e.outcome).toBe('authentication_required');
    expect(shop.keys).toBe('');
  }));
});
