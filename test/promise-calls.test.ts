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

describe('holding a business to its word', () => {
  it.concurrent('writes the promise down, rings on the day, and quotes it to the next person', () => withWorld({}, async (w) => {
    const { get, post, phone, promisedCall, only, isDue } = tools(w);
    const e = await promisedCall();
    const p = await only(e);
    expect(p).toMatchObject({ quote: 'The refund will reach you within five working days, and your ticket number is 44718.', who: 'Dana', dated: true, status: 'waiting' });
    expect(p.askAt!.getTime()).toBeGreaterThan(p.dueAt.getTime());
    expect(w.net.texts.some((t) => /They promised something by \w+, \w+ \d+\. I will ring you/.test(t.body))).toBe(true);
    const page = await (await get(`/r/${e.token}`)).text();
    expect(page).toContain('What they promised'); expect(page).toContain('It happened'); expect(page).not.toContain('It did not'); expect(page).toContain('Hear them say it');

    // Not due: nobody is rung.
    const you = phone(customer({ when: /good time\?/, say: 'Yes.' }, { when: /has it happened\?/i, say: "No, it hasn't." }, { when: /shall i ring them/i, say: 'Yes please.' }, { when: /dialling now/i, hangup: true }));
    await w.sb.tick();
    expect(you.heard).toEqual([]);

    const next = shop('Lee', 'I will do it myself. It will be with you by tomorrow.');
    w.net.book[SHOP] = { answer: next };
    await isDue(p.id);
    const chase = await w.until('the chase', async () => (await w.repo.openErrands())[0]);
    expect(you.heard[0]).not.toMatch(/Acme|refund/); // whoever answered has not said they can talk yet
    expect(you.heard.join(' ')).toMatch(/Dana at Acme Appliances told you: "The refund will reach you within five working days/);
    await finished(w, chase.id);
    const spoken = next.heard.join(' ');
    expect(spoken).toMatch(/automated assistant.*Dana on your team told them, and I quote: "The refund will reach you.*That has not happened\. The reference is 4 4 7 1 8\./s);
    expect(await w.repo.promise(p.id)).toMatchObject({ status: 'broken', chasedBy: chase.id });
    await clock.sleep(7_000); await w.sb.settle();

    // The second report carries the first promise, and the third call would mention both.
    const second = await only(chase);
    expect(second.who).toBe('Lee');
    const now = await (await get(`/r/${chase.token}`)).text();
    expect(now).toContain('What they have promised so far'); expect(now).toContain('Not kept'); expect(now).toContain('Dana');
    expect((await w.sb.chaseLine(second)).line).toMatch(/Lee on your team.*It is the second date they have been given\. The reference is 4 4 7 1 8\./s);
    expect(await w.repo.wordKept()).toContainEqual({ number: SHOP, label: 'Acme Appliances', kept: 0, broken: 1, waiting: 1 });

    // Ringing you about it did not wait for silence: you picked up near the end of the introduction.
    const lines = await w.repo.transcript(chase.id);
    const at = (re: RegExp) => new Date(lines.find((l) => re.test(l.text))!.at).getTime();
    expect(at(/^Ringing you/) - at(/^A person answered/)).toBeGreaterThan(4_000);

    // Deleting the first call leaves the second whole.
    await post(`/r/${e.token}/delete`);
    expect(await w.repo.promises(e.id)).toEqual([]);
    expect((await get(`/r/${chase.token}`)).status).toBe(200);
  }), 60_000);

  it.concurrent('takes yes for an answer', () => withWorld({}, async (w) => {
    const { phone, promisedCall, only, isDue } = tools(w);
    const a = await only(await promisedCall());
    const yes = phone(customer({ when: /good time\?/, say: 'Yes.' }, { when: /has it happened\?/i, say: 'Yes, it came on Tuesday.' }));
    await isDue(a.id);
    await w.until('kept', async () => (await w.repo.promise(a.id))!.status === 'kept');
    await w.until('goodbye', async () => /marked it as kept/.test(yes.heard.join()));
  }), 60_000);
  it.concurrent('stops when told to stop', () => withWorld({}, async (w) => {
    const { phone, promisedCall, only, isDue } = tools(w);
    const b = await only(await promisedCall());
    phone(customer({ when: /good time\?/, say: "Don't call me about this." }));
    await isDue(b.id);
    await w.until('dropped', async () => (await w.repo.promise(b.id))!.status === 'dropped');
  }), 60_000);
  it.concurrent('puts it off when asked to', () => withWorld({}, async (w) => {
    const { phone, promisedCall, only, isDue } = tools(w);
    const c = await only(await promisedCall());
    phone(customer({ when: /good time\?/, say: "I'm driving, try tomorrow." }));
    await isDue(c.id);
    const later = await w.until('put off', async () => { const p = (await w.repo.promise(c.id))!; return p.askAt && p.askAt.getTime() > clock.ms() + 20 * 3_600_000 && p; });
    expect(later.status).toBe('waiting');
  }), 60_000);

  it.concurrent('tries twice at most, says nothing to a voicemail, and then only sends a text', () => withWorld({}, async (w) => {
    const { get, post, phone, promisedCall, only, isDue } = tools(w);
    const p = await only(await promisedCall());
    const box = new Actor([]);
    w.net.book[USER] = { answer: box, amd: 'machine_start' };
    await isDue(p.id);
    await w.until('the hang-up', async () => box.gone);
    expect(box.heard.join(' ')).not.toMatch(/Acme|refund|kettle/);
    expect((await w.repo.promise(p.id))!).toMatchObject({ asks: 1, status: 'waiting' });
    w.net.book[USER] = { fails: 'no-answer' };
    const texts = w.net.texts.length;
    await isDue(p.id);
    await w.until('a text', async () => w.net.texts.slice(texts).some((t) => /I tried to ask whether Acme Appliances did what they said/.test(t.body)));
    expect((await w.repo.promise(p.id))!).toMatchObject({ asks: 2, askAt: null });
  }), 60_000);

  it.concurrent('can be settled on the report, and shows the words before it calls', () => withWorld({}, async (w) => {
    const { get, post, phone, promisedCall, only, isDue } = tools(w);
    const e = await promisedCall('Someone will call you back about it.');
    const p = await only(e);
    expect(p.dated).toBe(false);
    const at = (what: string) => `/r/${e.token}/promise/${p.id}/${what}`;
    await post(at('kept')); expect((await w.repo.promise(p.id))!.status).toBe('kept');
    await post(at('waiting')); await post(at('broken'));
    const shown = await (await get(at('chase'))).text();
    expect(shown).toContain('and I quote: &quot;Someone will call you back about it.&quot;');
    expect((await w.repo.openErrands()).length).toBe(0);
    // Only the practice line may be rung early, and only this report's link reaches this promise.
    const other = await promisedCall();
    await post(`/r/${other.token}/promise/${p.id}/kept`); expect((await w.repo.promise(p.id))!.status).toBe('broken');
    await post(at('ask')); expect((await w.repo.promise(p.id))!.asks).toBe(0);

    w.net.book[SHOP] = { answer: new Business(async (b) => { await b.say('Please hold.'); await b.wait(600_000); }) };
    const go = (await post(at('chase'))).headers.get('location')!;
    const again = (await post(at('chase'))).headers.get('location')!;
    expect(again).toBe(go); // pressing twice calls once
    const chase = (await w.repo.errandByToken(go.slice(3)))!;
    expect(await said(w, chase.id)).toContain('Dialling Acme Appliances');
    // A live call that shares nothing with the one being deleted keeps its own words.
    await w.sb.erase(e.id);
    expect((await w.repo.brief(chase.briefId)).need).toMatch(/what they said on \w+day, /);
    await w.sb.kill(chase.id, 'user'); await finished(w, chase.id);
  }), 60_000);

  it.concurrent('does not promise what was only offered', () => withWorld({}, async (w) => {
    const { get, post, phone, promisedCall, only, isDue } = tools(w);
    w.net.book[SHOP] = { answer: shop('Dana', 'I could offer you ten percent off by Friday, if you like.') };
    phone(customer());
    const e = await finished(w, (await ask(w, 'Chase the refund for my kettle, call 212 555 0123.')).id);
    await clock.sleep(7_000); await w.sb.settle();
    expect(await w.repo.promises(e.id)).toEqual([]);
    await w.until('their words', async () => (await w.repo.errand(e.id))!.outcome === 'connected');
  }), 60_000);

  it.concurrent('says when you were joined but not heard', () => withWorld({}, async (w) => {
    w.net.book[SHOP] = { answer: new Business(async (b) => { await b.say('Please hold.'); await b.wait(10_000); await b.say('Hello, this is Dana, how can I help you?'); await b.hears(/on the line now/i); await b.wait(3_000); await b.say('Hello? I cannot hear anyone, so I will close this call.'); await b.wait(1_000); b.hangup(); }) };
    w.net.book[USER] = { answer: new Actor([]) };
    const mute = await finished(w, (await ask(w, 'Chase the refund for my kettle, call 212 555 0123.')).id);
    expect(mute.outcome).toBe('not_heard');
    // Their words turn up long after the report was written.
    await clock.sleep(8_000); await w.sb.settle();
    await w.sb.onTranscript(mute.id, { TranscriptionEvent: 'transcription-content', Track: 'outbound_track', TranscriptionData: JSON.stringify({ transcript: 'Yes, I am here.' }) });
    await w.sb.settle();
    expect((await w.repo.report(mute.id))!.outcome).toBe('connected');
  }), 60_000);

  it.concurrent('shows a judge the whole story from one dialled call', () => withWorld({ PRACTICE_CHECK_SECONDS: '45' }, async (w) => {
    const you = customer(
      { when: /good time\?/, say: 'Yes.' }, { when: /has it happened\?/i, say: 'No, nothing came.' }, { when: /shall i ring them/i, say: 'Yes.' }, { when: /dialling now/i, hangup: true },
      { when: /postcode/i, say: 'It is 94110.' }, { when: /put it right now/i, say: 'Yes please.' }, { when: /anything else/i, say: 'No, that is all, goodbye.' });
    w.net.book[USER] = { answer: you };
    const first = await finished(w, (await ask(w, 'Chase my refund for a billing dispute, and call the practice line.')).id);
    // Nobody presses anything from here on.
    const chase = await w.until('the call back', async () => (await w.repo.openErrands())[0]);
    expect(you.heard.join(' ')).toMatch(/let's pretend it is already \w+, \w+ \d+\. On \w+, \w+ \d+, Priya at Northwind Broadband told you/);
    await finished(w, chase.id);
    expect((await w.repo.transcript(chase.id)).map((l) => l.text).join(' ')).toMatch(/Priya on your team told them, and I quote/);
    expect((await w.repo.transcript(chase.id)).map((l) => l.text).join(' ')).toContain('this is Daniel');
    // The story ends there. It must not go round again.
    await clock.sleep(90_000); await w.sb.settle();
    expect(await w.repo.openErrands()).toEqual([]);
    expect((await w.repo.promises(chase.id)).every((p) => p.askAt === null && p.asks === 0)).toBe(true);
    expect((await w.repo.promises(first.id)).filter((p) => p.asks).length).toBe(1);
  }), 60_000);
});
