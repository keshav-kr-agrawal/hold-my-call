import { describe, expect, it } from 'vitest';
import { clock } from '../src/clock.js';
import { Actor, Business, SHOP, USER, ask, finished, said, withWorld } from './helpers.js';
import type { World } from '../sim/world.js';
import type { Errand } from '../src/domain/types.js';

/** One world for each test, so they can run side by side. */
const tools = (w: World) => {
  const get = (path: string) => fetch(w.url() + path, { redirect: 'manual' });
  const post = (path: string) => fetch(w.url() + path, { method: 'POST', redirect: 'manual' });
  const phone = (person: Actor) => { w.net.book[USER] = { answer: person }; return person; };
  /** Makes a call that ends with a promise, and returns it. */
  const promisedCall = async (says = 'I am sorry. The refund will reach you within five working days, and your ticket number is 44718.'): Promise<Errand> => {
    w.net.book[SHOP] = { answer: shop('Dana', says) };
    phone(customer());
    const e = await finished(w, (await ask(w, 'Chase the refund for my kettle, order number 4471, call 212 555 0123.')).id);
    await w.until('the promise', async () => (await w.repo.promises(e.id)).length > 0);
    await clock.sleep(7_000); await w.sb.settle();
    return e;
  };
  const only = async (e: Errand) => { const all = await w.repo.promises(e.id); expect(all).toHaveLength(1); return all[0]!; };
  const isDue = async (id: string) => { await w.repo.askAgain(id, new Date(clock.ms() - 1000)); await w.sb.tick(); };
  /** The day has passed. */
  const passed = (id: string) => w.db.query(`update promises set due_at=$2 where id=$1`, [id, new Date(clock.ms() - 1000)]);
  return { get, post, phone, promisedCall, only, isDue, passed };
};

/** A shop that says it will do something, then hangs up once the customer has answered. */
const shop = (name: string, says: string) => new Business(async (b) => {
  await b.say('Thank you for calling Acme Appliances.', 'Please hold for the next available agent.');
  await b.wait(12_000);
  await b.say(`Hello, Acme Appliances, this is ${name} speaking. How can I help you?`);
  await b.hears(/kettle|mine/i);
  await b.say(says);
  await b.wait(3_000);
  b.hangup();
});
const customer = (...rules: ConstructorParameters<typeof Actor>[0]) => new Actor([...rules, { when: /connecting you now/i, say: 'Hi, it is about my kettle.', times: 5 }]);

describe('what a promise must never cause', () => {
  it.concurrent('says nothing private until the right person agrees', () => withWorld({}, async (w) => {
    const { phone, promisedCall, only, isDue } = tools(w);
    const p = await only(await promisedCall());
    for (const says of ["Hi, you've reached Sam. Leave a message after the beep.", 'What is this about?']) {
      const other = phone(new Actor([{ when: /good time\?|say yes to go on/, say: says, times: 1 }]));
      await isDue(p.id);
      await w.until('the hang-up', async () => other.gone);
      expect(other.heard.length).toBeGreaterThan(0);
      expect(other.heard.join(' ')).not.toMatch(/Dana|Acme|refund|kettle/);
      await clock.sleep(2_000);
    }
    expect((await w.repo.promise(p.id))!.status).toBe('waiting');
  }), 60_000);

  it.concurrent('presses at the same moment make one call', () => withWorld({}, async (w) => {
    const { post, promisedCall, only, passed } = tools(w);
    const e = await promisedCall();
    const p = await only(e);
    // Before the day, there is nothing to complain about.
    expect((await post(`/r/${e.token}/promise/${p.id}/chase`)).headers.get('location')).toBe(`/r/${e.token}?did=early`);
    await post(`/r/${e.token}/promise/${p.id}/broken`); expect((await w.repo.promise(p.id))!.status).toBe('waiting');
    await passed(p.id);
    w.net.book[SHOP] = { answer: new Business(async (b) => { await b.say('Please hold.'); await b.wait(600_000); }) };
    const go = await Promise.all([1, 2, 3].map(async () => (await post(`/r/${e.token}/promise/${p.id}/chase`)).headers.get('location')));
    expect(new Set(go).size).toBe(1);
    await Promise.all([1, 2, 3].map(() => post(`/r/${e.token}/again`)));
    const open = await w.repo.openErrands();
    expect(open).toHaveLength(1);
    await w.sb.kill(open[0]!.id, 'user'); await finished(w, open[0]!.id);
  }), 60_000);

  it.concurrent('a call back that reached nobody can be made again, with its history', () => withWorld({ MAX_ATTEMPTS: '1' }, async (w) => {
    const { get, post, promisedCall, only, passed } = tools(w);
    const e = await promisedCall();
    const p = await only(e);
    await passed(p.id);
    w.net.book[SHOP] = { fails: 'busy' };
    const first = (await post(`/r/${e.token}/promise/${p.id}/chase`)).headers.get('location')!;
    const failed = (await w.repo.errandByToken(first.slice(3)))!;
    await finished(w, failed.id);
    expect(await (await get(`/r/${e.token}`)).text()).toContain('I called them back, but could not put you through.');
    w.net.book[SHOP] = { answer: shop('Lee', 'It will be with you by tomorrow.') };
    const second = (await post(`${first}/again`)).headers.get('location')!;
    expect(second).not.toBe(first);
    const again = (await w.repo.errandByToken(second.slice(3)))!;
    expect((await w.repo.trailBefore(again.id)).map((t) => t.id)).toEqual([p.id]);
    await finished(w, again.id);
    expect(await said(w, again.id)).toContain('Dana on your team told them');
  }), 60_000);

  it.concurrent('rings one phone about one promise at a time, and survives a restart', () => withWorld({}, async (w) => {
    const { phone, promisedCall, only, isDue } = tools(w);
    const a = await only(await promisedCall());
    const b = await only(await promisedCall());
    phone(new Actor([]));
    for (const p of [a, b]) await w.repo.askAgain(p.id, new Date(clock.ms() - 1000));
    await w.sb.tick();
    expect((await w.repo.promise(a.id))!.asks + (await w.repo.promise(b.id))!.asks).toBe(1);
    // A crash between claiming a promise and ringing leaves it due again.
    const waiting = (await w.repo.promise(a.id))!.asks ? b : a;
    await w.repo.askAgain(waiting.id, new Date(clock.ms() - 1000));
    expect(await w.repo.takeDuePromises()).toHaveLength(1);
    expect((await w.repo.promise(waiting.id))!.askAt).not.toBeNull();
    // Answering by mistake and taking it back brings the call back too.
    await w.repo.settlePromise(waiting.id, 'kept'); await w.repo.reopenPromise(waiting.id, true);
    expect((await w.repo.promise(waiting.id))!.askAt!.getTime()).toBe(waiting.dueAt.getTime() + 60_000);
    // Over the caller's own daily limit, nobody is rung.
    await w.repo.charge({ errandId: a.errandId, userId: (await w.repo.errand(a.errandId))!.userId, kind: 'voice', units: 100, unitPrice: 1 });
    await isDue(waiting.id);
    expect((await w.repo.promise(waiting.id))!.asks).toBe(0);
  }), 60_000);

  it.concurrent('shares a report without the power to act on it, and deletes for good', () => withWorld({}, async (w) => {
    const { get, post, promisedCall } = tools(w);
    const e = await promisedCall();
    const link = /data-url="[^"]*(\/s\/[^"]+)"/.exec(await (await get(`/r/${e.token}`)).text())![1]!;
    const shown = await (await get(link)).text();
    expect(shown).toContain('The refund will reach you');
    expect(shown).not.toContain(e.token); expect(shown).not.toMatch(/method="post"/);
    expect((await get(`${link}/transcript.txt`)).status).toBe(200);
    expect((await get(`${link}/recording`)).status).toBeLessThan(300);
    expect((await get(`${link.slice(0, -3)}abc`)).status).toBe(404);
    // The report writer may still be at work when somebody deletes the call.
    await post(`/r/${e.token}/delete`);
    await w.repo.saveReport({ errandId: e.id, summary: 'late', menuPath: [], holdSeconds: 0, outcome: 'connected', reference: 'X1', recordingUrl: null, transcriptUrl: null });
    await w.repo.setReference(e.id, 'X1');
    await w.repo.addPromises(e.id, [{ quote: 'It will come by Friday.', who: null, at: clock.now(), due: clock.now(), dated: true }], true);
    expect(await w.repo.report(e.id)).toBeFalsy(); expect(await w.repo.promises(e.id)).toEqual([]); expect((await w.repo.errand(e.id))!.reference).toBeNull();
    expect((await get(link)).status).toBe(404);
  }), 60_000);
});
