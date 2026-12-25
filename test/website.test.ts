import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clock } from '../src/clock.js';
import { accountNumber } from '../src/calls/intake.js';
import { Actor, Business, MAIN, SHOP, USER, finished, reaches, said, world } from './helpers.js';
import type { World } from '../sim/world.js';

let w: World;
beforeAll(async () => { w = await world({ CONTACT_EMAIL: 'help@example.com' }); });
afterAll(() => w.close());
const get = (path: string, init: RequestInit = {}) => fetch(w.url() + path, { redirect: 'manual', ...init });
const post = (path: string, body: Record<string, string> = {}, headers: Record<string, string> = {}) => get(path, { method: 'POST', body: new URLSearchParams(body), headers });
const operator = { authorization: `Basic ${Buffer.from('operator:simulator-only').toString('base64')}` };
const write = (over: Record<string, string> = {}) => post('/start', { who: 'other', target: '212 555 0123', label: 'Acme Appliances', need: 'chase the refund for my kettle', avoid: "Be polite, and don't mention that I am moving", name: 'Asha', account: 'order 4471', ...over });
const codeOf = async (path: string) => /class="typed code">(\d{6})/.exec(await (await get(path)).text())![1]!;

describe('handing over a call on the website', () => {
  it('dials nobody until its author calls in, then follows the brief', async () => {
    w.net.book[SHOP] = { answer: new Business(async (b) => { await b.say('Please hold for the next available agent.'); await b.wait(600_000); }) };
    const before = (await w.repo.recentErrands(50)).length;
    const at = (await write()).headers.get('location')!;
    expect(at).toMatch(/^\/start\/[\w-]{32}$/);
    const page = await (await get(at)).text();
    expect(page).toContain('Acme Appliances');
    expect(page).toContain(`tel:${MAIN},,,`);
    expect(await (await get(`${at}/state`)).json()).toEqual({ go: null });
    expect((await w.repo.recentErrands(50)).length).toBe(before);

    const heard: string[] = [];
    await w.call(USER, new Actor([
      { when: /in one breath|something new/i, press: await codeOf(at) },
      { when: /go ahead\?/, say: 'Yes.' },
      { when: /goodbye|dialling now/i, hangup: true },
    ], (who, text) => { if (who === 'hears') heard.push(text); }));
    const go = await w.until('the page to move on', async () => (await (await get(`${at}/state`)).json()).go);
    const moved = await get(go);
    expect(moved.headers.get('set-cookie')).toMatch(/^calls=[\w-]{32}; .*HttpOnly/);
    const token = moved.headers.get('location')!.slice(3);
    const e = (await w.repo.errandByToken(token))!;
    const b = await w.repo.brief(e.briefId);
    expect(b).toMatchObject({ target: SHOP, targetLabel: 'Acme Appliances', forbidden: ["Be polite, and don't mention that I am moving"] });
    expect(b.identifiers).toEqual([{ label: 'order number', value: '4471' }]);
    expect(heard.join(' ')).toMatch(/refund for (?:your|my) kettle/);

    // The live view, then the end of it.
    await reaches(w, e.id, 'on_hold');
    const live = await (await get(`/r/${token}/live`)).json();
    expect(live).toMatchObject({ done: false, settled: false });
    expect(live.html).toContain('data-count');
    // It cannot be deleted from under the call.
    expect((await post(`/r/${token}/delete`)).status).toBe(303);
    expect((await w.repo.errandByToken(token))?.id).toBe(e.id);
    await post(`/r/${token}/stop`); await finished(w, e.id);
    expect(await (await get(`/r/${token}/live`)).json()).toMatchObject({ done: true });
    expect(await (await get('/calls', { headers: { cookie: `calls=${token}` } })).text()).toContain('Acme Appliances');
    expect(await (await get('/calls')).text()).toContain('Nothing here yet');

    // Used codes are spent.
    expect(await w.repo.draftByCode((await w.repo.draftByToken(at.slice(7)))!.code)).toBeNull();

    // Deleting really deletes.
    const gone = await post(`/r/${token}/delete`, {}, { cookie: `calls=${token}` });
    expect(gone.headers.get('set-cookie')).toContain('calls=;');
    expect((await get(`/r/${token}`)).status).toBe(404);
    expect(await said(w, e.id)).toBe('');
    expect(await w.repo.brief(e.briefId)).toMatchObject({ need: '', identifiers: [], forbidden: [] });
    expect((await post('/lookup', { code: e.code, last4: USER.slice(-4) })).status).toBe(404);
  });

  it('says what is wrong next to the field, and keeps what was typed', async () => {
    const page = async (r: Response) => { expect(r.status).toBe(422); return r.text(); };
    expect(await page(await write({ target: '911' }))).toContain('cannot call emergency');
    expect(await page(await write({ target: '12' }))).toContain('not a full phone number');
    expect(await page(await write({ target: '+13125550188' }))).toContain('I can only call the practice business');
    expect(await page(await write({ target: '+18002738255' }))).toContain('crisis line');
    expect(await page(await write({ need: '' }))).toContain('Tell me what you need');
    const card = await page(await write({ account: '4111 1111 1111 1111' }));
    expect(card).toContain('looks like a card number');
    expect(card).toContain('chase the refund for my kettle');
    expect(await page(await write({ need: 'reset it, my password is 88123' }))).toContain('looks like a password');
    // Talking about a secret is fine. Telling me one is not.
    expect((await write({ need: 'reset my online password' })).status).toBe(303);
    expect(await page(await write({ need: '<script>alert(1)</script>', target: '1' }))).not.toContain('<script>alert');
  });

  it('forgets a code after half an hour, and says so', async () => {
    const at = (await write()).headers.get('location')!;
    const code = await codeOf(at);
    await w.db.query('update drafts set expires_at=$1 where token=$2', [new Date(clock.ms() - 1000), at.slice(7)]);
    expect(await w.repo.draftByCode(code)).toBeNull();
    const page = await get(at);
    expect(page.status).toBe(410);
    expect(await page.text()).toContain('Nobody was called');
  });

  it('hangs up on someone guessing codes', async () => {
    const heard: string[] = [];
    const guess = { when: /in one breath|something new|cannot find that code\. /i, press: '000001' };
    await w.call(USER, new Actor([guess, { ...guess }, { ...guess }], (who, t) => { if (who === 'hears') heard.push(t); }));
    const shut = (n: number) => w.until('a goodbye', async () => heard.filter((t) => /cannot find that code either/.test(t)).length === n);
    await shut(1);
    await w.call(USER, new Actor([guess, { ...guess }, { ...guess }], (who, t) => { if (who === 'hears') heard.push(t); }));
    await shut(2);
    // By now even a real code is refused from this phone.
    const real = await codeOf((await write()).headers.get('location')!);
    await w.call(USER, new Actor([{ ...guess, press: real }], (who, t) => { if (who === 'hears') heard.push(t); }));
    await shut(3);
  });

  it('reads account numbers the way people write them', () => {
    expect(accountNumber('4471-A')).toEqual({ label: 'account number', value: '4471-A' });
    expect(accountNumber('Order no. 88 12')).toEqual({ label: 'order number', value: '8812' });
    expect(accountNumber('policy number: hx 201')).toEqual({ label: 'policy number', value: 'HX201' });
  });
});

describe('the rest of the site', () => {
  it('lets search engines see only the public pages', async () => {
    for (const p of ['/', '/privacy', '/terms']) { const t = await (await get(p)).text(); expect(t).toContain('og:image'); expect(t).not.toContain('noindex'); }
    for (const p of ['/calls', '/nowhere']) expect(await (await get(p)).text()).toContain('noindex');
    expect((await get('/nowhere')).status).toBe(404);
    expect(await (await get('/robots.txt')).text()).toContain('Disallow: /r/');
    expect(await (await get('/privacy')).text()).toContain('help@example.com');
  });
  it('gives the operator each page, a search and a filter', async () => {
    for (const p of ['', '/calls', '/numbers', '/speed', '/setup']) {
      expect((await get(`/console${p}`)).status).toBe(401);
      expect((await get(`/console${p}`, { headers: operator })).status).toBe(200);
    }
    const u = await w.repo.userByPhone('+14155550013');
    const { errand } = await w.sb.submit(await w.repo.confirmBrief({ userId: u.id, intent: 'other', need: 'ask about 100% cotton', target: '+13125550188', targetLabel: 'Loom & Co', identifiers: [], forbidden: [], preferredOutcome: null }), 'user');
    await w.sb.settle();
    const rows = async (q: string) => (await get(`/console/calls?${q}`, { headers: operator })).text();
    expect(await rows('q=loom')).toContain(errand.token);
    expect(await rows('q=3125550188')).toContain(errand.token);
    expect(await rows('q=%25')).toContain('No calls match');
    expect(await rows('q=loom&show=missed')).toContain(errand.token);
    expect(await rows('q=loom&show=connected')).toContain('No calls match');
    expect((await get('/console/calls?page=-4&show=zzz', { headers: operator })).status).toBe(200);
  });
});

it('counts wrong passwords by the address our own proxy saw, not one the visitor made up', async () => {
  const wrong = (i: number) => get('/console', { headers: { authorization: `Basic ${Buffer.from('operator:guess').toString('base64')}`, 'x-forwarded-for': `10.0.0.${i}, 203.0.113.9` } });
  const seen = await Promise.all(Array.from({ length: 25 }, (_, i) => wrong(i)));
  expect(seen.filter((r) => r.status === 429).length).toBe(5);
  expect((await get('/console', { headers: { ...operator, 'x-forwarded-for': '203.0.113.9' } })).status).toBe(200);
});
it('keeps cleaning up when one recording cannot be deleted', async () => {
  const user = await w.repo.userByPhone('+14155550188');
  const brief = await w.repo.confirmBrief({ userId: user.id, intent: 'other', need: 'test', target: SHOP, targetLabel: 'Acme', identifiers: [], forbidden: [], preferredOutcome: null });
  const old = new Date(clock.ms() - 60 * 86_400_000);
  for (const sid of ['REstuck', 'REfine']) {
    const e = await w.repo.createErrand(brief);
    await w.repo.addLeg({ errandId: e.id, role: 'target', callSid: `CA${sid}`, from: MAIN, to: SHOP, direction: 'outbound', startedAt: old, endedAt: old, status: 'completed' });
    await w.repo.setRecording(`CA${sid}`, sid, '/x');
    await w.db.query(`update errands set status='failed', outcome_code='error', ended_at=$2, created_at=$2 where id=$1`, [e.id, old]);
  }
  const real = w.net.deleteRecording.bind(w.net);
  w.net.deleteRecording = async (sid: string) => { if (sid === 'REstuck') throw new Error('no'); return real(sid); };
  await w.sb.tick();
  w.net.deleteRecording = real;
  expect(w.net.deleted).toContain('REfine'); expect(w.net.deleted).not.toContain('REstuck');
});

it('replaces the old slip when it is changed, and shows what will be said', async () => {
  const first = (await write({ need: 'cancel my order because I am moving' })).headers.get('location')!;
  const shown = await (await get(first)).text();
  expect(shown).toContain('They would like to cancel their order.');
  const code = await codeOf(first);
  const form = await (await get(`/?edit=${first.slice(7)}`)).text();
  const edit = /name="edit" value="([^"]+)"/.exec(form)![1]!;
  const second = (await write({ edit })).headers.get('location')!;
  expect(await w.repo.draftByCode(code)).toBeNull();
  expect((await get(second)).status).toBe(200); expect((await get(first)).status).toBe(410);
});
it('lists a report that was opened by its link', async () => {
  const e = (await w.repo.recentErrands(50)).find((x) => x.code)!;
  const cookie = (await get(`/r/${e.token}`)).headers.get('set-cookie')!.split(';')[0]!;
  expect(await (await get('/calls', { headers: { cookie } })).text()).toContain(`/r/${e.token}`);
});
