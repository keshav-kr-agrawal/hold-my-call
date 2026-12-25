import { Actor, Business, MAIN, PRACTICE, USER, makeWorld, type World } from '../sim/world.js';
import type { Errand } from '../src/domain/types.js';
import { clock } from '../src/clock.js';
export { Actor, Business, MAIN, PRACTICE, USER };

export const SHOP = '+12125550123';
clock.setScale(20);

/** Allows any hour, so tests do not depend on when they run. */
export const world = (env: Record<string, string> = {}, more: Parameters<typeof makeWorld>[0] = {}) =>
  makeWorld({ env: { ALLOWED_TARGETS: SHOP, CALL_WINDOW_START: '0', CALL_WINDOW_END: '24', MOCK_HOLD_SECONDS: '20', ...env }, ...more });

let starting = 0;
const gate: (() => void)[] = [];
export async function withWorld(env: Record<string, string>, fn: (w: World) => Promise<void>, more: Parameters<typeof makeWorld>[0] = {}) {
  starting++;
  const w = await world(env, more).finally(() => { if (--starting === 0) for (const go of gate.splice(0)) go(); });
  // Opening a database blocks this thread for seconds of simulated time, so nobody dials until all are open.
  if (starting) await new Promise<void>((r) => gate.push(r));
  try { await fn(w); if (w.net.problems.length) throw new Error(`Twilio would have complained: ${w.net.problems.join('; ')}`); } finally { await w.close(); }
}

export const caller = (request: string) => new Actor([
  { when: /in one breath|something new/i, say: request },
  { when: /go ahead\?/, say: 'Yes.' },
  { when: /goodbye|dialling now/i, hangup: true },
]);
export const user = () => new Actor([
  { when: /connecting you now/i, say: 'Hi, it is me, I am the account holder.', times: 5 },
  { when: /anything else/i, say: 'No, that is all, goodbye.', hangup: true },
  { when: /postcode/i, say: 'It is 94110.' },
  { when: /half price/i, say: 'No, please go ahead with the cancellation.' },
]);

/** Calls in, confirms, and returns the errand as soon as it exists. */
export async function ask(w: World, request: string): Promise<Errand> {
  const before = (await w.repo.recentErrands(50)).length;
  await w.call(USER, caller(request));
  return w.until('an errand', async () => { const all = await w.repo.recentErrands(50); return all.length > before && all[0]; });
}
export const reaches = (w: World, id: string, status: string) => w.until(`status ${status}`, async () => { const e = await w.repo.errand(id); return e?.status === status && e; });
export async function finished(w: World, id: string): Promise<Errand> {
  await w.until('the errand to end', async () => (await w.repo.errand(id))?.endedAt, 25_000)
    .catch(async (err) => { throw new Error(`${err.message}\n${(await w.repo.transcript(id)).map((l) => `${l.speaker}: ${l.text}`).join('\n')}`); });
  await w.until('the hang-ups to land', async () => (await w.repo.legs(id)).filter((l) => l.role !== 'user').every((l) => l.endedAt));
  await w.sb.settle();
  return (await w.repo.errand(id))!;
}
export const said = async (w: World, id: string, speaker?: string) => (await w.repo.transcript(id)).filter((l) => !speaker || l.speaker === speaker).map((l) => l.text).join('\n');
