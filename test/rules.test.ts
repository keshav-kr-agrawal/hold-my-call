import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clock } from '../src/clock.js';
import { SHOP, USER, MAIN, PRACTICE, world, Business, ask, finished, reaches } from './helpers.js';

const brief = (userId: string, more = {}) => ({ userId, intent: 'cancel' as const, need: 'cancel my plan', target: SHOP, targetLabel: 'Acme', identifiers: [{ label: 'account number', value: '88120034' }], forbidden: [], preferredOutcome: null, ...more });
let w: Awaited<ReturnType<typeof world>>;
beforeAll(async () => { w = await world({ USER_DAILY_CAP_CENTS: '100', MAX_CONCURRENT_CALLS: '1' }); });
afterAll(() => w.close());
const as = (path: string, init: RequestInit = {}) => fetch(`${w.url()}${path}`, { redirect: 'manual', ...init });
const operator = { authorization: `Basic ${Buffer.from('operator:simulator-only').toString('base64')}` };

describe('data rules', () => {
  it('will not start an errand whose brief was never confirmed', async () => {
    const user = await w.repo.userByPhone('+14155550001');
    const b = await w.repo.confirmBrief(brief(user.id));
    await w.db.query('update briefs set confirmed_at=null where id=$1', [b.id]);
    const e = await w.repo.createErrand(b);
    await expect(w.repo.move(e.id, 'dialing')).rejects.toThrow(/not confirmed/);
    await w.db.query('update briefs set confirmed_at=now() where id=$1', [b.id]);
    await w.repo.close(e.id, 'error', null);
  });
  it('encrypts identifiers at rest', async () => {
    const user = await w.repo.userByPhone('+14155550002');
    const b = await w.repo.confirmBrief(brief(user.id));
    const [raw] = await w.db.query('select * from briefs where id=$1', [b.id]);
    expect(JSON.stringify(raw)).not.toContain('88120034');
    expect((await w.repo.brief(b.id)).identifiers[0]!.value).toBe('88120034');
  });
  it('keeps the audit log and the ledger append only', async () => {
    await w.repo.audit('agent', 'x', 'y', 'z');
    await w.repo.charge({ kind: 'voice', units: 1, unitPrice: 1 });
    await expect(w.db.query('update audit_events set action=$1', ['changed'])).rejects.toThrow(/append only/);
    await expect(w.db.query('delete from audit_events')).rejects.toThrow(/append only/);
    await expect(w.db.query('delete from spend_ledger')).rejects.toThrow(/append only/);
  });
  it('refuses a status that skips steps, and an ending without an outcome', async () => {
    const user = await w.repo.userByPhone('+14155550003');
    const e = await w.repo.createErrand(await w.repo.confirmBrief(brief(user.id)));
    await expect(w.repo.move(e.id, 'connected')).rejects.toThrow(/cannot go from queued to connected/);
    await expect(w.db.query(`update errands set status='failed' where id=$1`, [e.id])).rejects.toThrow();
    await w.repo.close(e.id, 'error', null);
    expect(await w.repo.close(e.id, 'connected', null)).toBeNull();
  });
  it('keeps the recording of a disputed errand and deletes the others when they expire', async () => {
    const user = await w.repo.userByPhone('+14155550004');
    const make = async (sid: string) => {
      const e = await w.repo.createErrand(await w.repo.confirmBrief(brief(user.id)));
      await w.repo.addLeg({ errandId: e.id, role: 'target', callSid: sid, from: MAIN, to: SHOP, direction: 'outbound' });
      await w.repo.setRecording(sid, `RE-${sid}`, '/r/x');
      return e;
    };
    const [kept, gone] = [await make('CA-kept'), await make('CA-gone')];
    await expect(w.repo.setRecording('CA-kept', null, null)).rejects.toThrow(/recording kept/);
    for (const e of [kept, gone]) { await w.repo.close(e.id, 'no_answer', null); await w.db.query('update errands set ended_at=$2, created_at=$2 where id=$1', [e.id, new Date(clock.ms() - 40 * 86_400_000)]); }
    await w.repo.dispute(kept.id);
    await w.sb.tick();
    expect(w.net.deleted).toEqual(['RE-CA-gone']);
    expect((await w.repo.leg('CA-kept'))!.recordingSid).toBe('RE-CA-kept');
  });
});

describe('who may be called', () => {
  const check = async (target: string, phone = '+14155550010') => w.sb.check((await w.repo.userByPhone(phone)).id, target);
  it('dials only the practice line and the allowed list', async () => {
    expect((await check(PRACTICE)).ok).toBe(true);
    expect((await check(SHOP)).ok).toBe(true);
    expect((await check('+13125550188')).ok).toBe(false);
    expect((await check('+18002738255')) as any).toMatchObject({ ok: false, say: expect.stringContaining('crisis line') });
    expect((await check(MAIN)).ok).toBe(false);
  });
  it('stops at the daily limit', async () => {
    const u = await w.repo.userByPhone('+14155550011');
    await w.repo.charge({ userId: u.id, kind: 'voice', units: 1, unitPrice: 100 });
    expect(await w.sb.check(u.id, SHOP)).toMatchObject({ ok: false, outcome: 'spend_cap' });
    const { errand } = await w.sb.submit(await w.repo.confirmBrief(brief(u.id)), 'user');
    expect(await w.repo.errand(errand.id)).toMatchObject({ status: 'failed', outcome: 'spend_cap', attempts: 0 });
  });
});

describe('the web', () => {
  it('rejects webhooks and sockets that Twilio did not sign', async () => {
    for (const p of ['/twilio/intake', '/twilio/agent?e=x', '/twilio/status/target?e=x', '/mock/voice']) expect((await as(p, { method: 'POST', body: new URLSearchParams({ CallSid: 'CA1' }) })).status).toBe(403);
    const { WebSocket } = await import('ws');
    const code = await new Promise((r) => { const ws = new WebSocket(`${w.url().replace('http', 'ws')}/ws/agent`); ws.on('unexpected-response', (_q, res) => r(res.statusCode)); ws.on('error', () => {}); });
    expect(code).toBe(403);
  });
  it('locks the console', async () => {
    expect((await as('/console')).status).toBe(401);
    expect((await as('/console', { headers: { authorization: `Basic ${Buffer.from('operator:wrong').toString('base64')}` } })).status).toBe(401);
    expect((await as('/console', { headers: operator })).status).toBe(200);
    expect((await as('/console', { method: 'POST', headers: { ...operator, 'sec-fetch-site': 'cross-site' } })).status).toBeGreaterThanOrEqual(403);
  });
  it('shows a report, a transcript, a recording, and sets a reminder', async () => {
    w.net.book[SHOP] = { answer: new Business(async (b) => { await b.say('Please hold for the next available agent.'); await b.wait(600_000); }) };
    const run = await ask(w, 'Complain about a <b>faulty</b> kettle, call 212 555 0123.');
    const live = await reaches(w, run.id, 'on_hold');
    expect(await (await as(`/r/${live.token}`)).text()).toContain('Stop this call');
    const busy = await w.sb.check((await w.repo.userByPhone('+14155550012')).id, SHOP);
    expect(busy).toMatchObject({ ok: false, say: expect.stringContaining('lines are busy') });
    expect((await as('/console/live', { headers: operator })).status).toBe(200);
    expect((await as(`/r/${live.token}/stop`, { method: 'POST' })).status).toBe(303);
    const e = await finished(w, run.id);
    const page = await (await as(`/r/${e.token}`)).text();
    expect(page).toContain('Call stopped');
    expect(page).not.toContain('<b>faulty');
    expect(await (await as(`/r/${e.token}/transcript.txt`)).text()).toContain('Please hold');
    expect((await as(`/r/${e.token}/recording`)).status).toBe(404);
    expect((await as(`/r/${'x'.repeat(32)}`)).status).toBe(404);
    expect((await as(`/r/${e.token}/remind`, { method: 'POST' })).status).toBe(303);
    await w.db.query('update reminders set due_at=$1', [new Date(clock.ms() - 1000)]);
    const sent = w.net.texts.length;
    await w.sb.tick(); await w.sb.settle();
    expect(w.net.texts.slice(sent).map((t) => t.body).join()).toContain('remind you');
    const found = await as('/lookup', { method: 'POST', body: new URLSearchParams({ code: e.code, last4: USER.slice(-4) }) });
    expect(found.headers.get('location')).toBe(`/r/${e.token}`);
  });
  it('slows down guessing', async () => {
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await as('/lookup', { method: 'POST', body: new URLSearchParams({ code: '000000', last4: '0000' }) })).status);
    expect(codes).toContain(404);
    expect(codes.at(-1)).toBe(429);
  });
  it('serves its static files', async () => {
    for (const f of ['site.css', 'site.js', 'share.png', 'icon-180.png', 'icon.svg', 'hold.mp3', 'archivo.woff2']) expect((await as(`/assets/${f}`)).status).toBe(200);
    expect((await as('/healthz')).status).toBe(200);
  });
});
