import { randomBytes } from 'node:crypto';
import { clock } from '../src/clock.js';
import { loadConfig, type Config } from '../src/config.js';
import { emptyDb, openDb } from '../src/db/index.js';
import type { Brain } from '../src/brain/llm.js';
import { buildApp } from '../src/web/server.js';
import { speechMs } from '../src/domain/words.js';
import { Line, SimTwilio, type Person } from './twilio.js';

export const USER = '+14155550142';
export const MAIN = '+14155550100';
export const PRACTICE = '+14155550199';

let blank: Promise<Blob> | undefined;
/** The whole product running in one process, with a pretend phone network around it. */
export async function makeWorld(o: { scale?: number; port?: number; env?: Record<string, string>; brain?: Brain; dataDir?: string } = {}) {
  if (o.scale) clock.setScale(o.scale);
  const authToken = randomBytes(16).toString('hex');
  const cfg: Config = loadConfig({
    PRACTICE_CHECK_SECONDS: '0',
    PUBLIC_URL: 'https://sim.holdmycall.test', TWILIO_ACCOUNT_SID: 'ACsimulated', TWILIO_AUTH_TOKEN: authToken,
    MAIN_NUMBER: MAIN, MOCK_NUMBER: PRACTICE, ENCRYPTION_KEY: randomBytes(32).toString('base64'), CONSOLE_PASSWORD: 'simulator-only',
    LOG_LEVEL: 'silent', ...o.env,
  });
  const url = process.env.SIM_DATABASE_URL;
  const db = await openDb({ dataDir: o.dataDir, url, from: o.dataDir || url ? undefined : await (blank ??= emptyDb()) });
  const net = new SimTwilio({ publicUrl: cfg.PUBLIC_URL, localUrl: '', accountSid: cfg.TWILIO_ACCOUNT_SID, authToken });
  const start = async (port = o.port ?? 0) => {
    const built = await buildApp({ cfg, db, phone: net, brain: o.brain });
    (net.opts as any).localUrl = (await built.app.listen({ port, host: '127.0.0.1' })).replace(/\/$/, '');
    return built;
  };
  let built = await start();
  net.book[PRACTICE] = { twiml: `${cfg.PUBLIC_URL}/mock/voice`, status: `${cfg.PUBLIC_URL}/mock/status` };
  return {
    cfg, db, net,
    get app() { return built.app; }, get sb() { return built.sb; }, get repo() { return built.repo; },
    url: () => net.opts.localUrl,
    /** Stops the web process and starts another on the same port and database, mid-call. */
    async restart() {
      const port = Number(new URL(net.opts.localUrl).port);
      await built.app.close();
      built = await start(port);
      await built.sb.recover();
    },
    call: (from: string, person: Person) => net.dialIn(from, MAIN, `${cfg.PUBLIC_URL}/twilio/intake`, person, `${cfg.PUBLIC_URL}/twilio/intake-status`),
    async until<T>(what: string, check: () => Promise<T | null | undefined | false>, realMs = 25_000): Promise<T> {
      const stop = Date.now() + realMs;
      for (;;) {
        const v = await check();
        if (v) return v;
        if (Date.now() > stop) throw new Error(`timed out waiting for: ${what}`);
        await new Promise((r) => setTimeout(r, 15));
      }
    },
    async close() { await built.sb.settle(); for (const l of net.lines.values()) l.hangup(); await new Promise((r) => setTimeout(r, 50)); await built.sb.settle(); await built.app.close(); await db.close(); },
  };
}
export type World = Awaited<ReturnType<typeof makeWorld>>;

/** Says things back after a human pause. Rules are tried in order and each is used once unless `always`. */
export class Actor implements Person {
  heard: string[] = [];
  said: string[] = [];
  keys: string[] = [];
  line: Line | null = null;
  gone = false;
  private used = new Set<number>();
  constructor(private rules: { when: RegExp; say?: string; press?: string; hangup?: boolean; always?: boolean; times?: number }[], private onLine?: (who: 'hears' | 'says', text: string) => void) {}
  answered(line: Line) { this.line = line; this.gone = false; this.used.clear(); }
  hungUp() { this.gone = true; }
  digits(d: string) { this.keys.push(d); }
  hear(text: string, line: Line) {
    this.heard.push(text);
    this.onLine?.('hears', text);
    const i = this.rules.findIndex((r, n) => r.when.test(text) && (r.always || !this.used.has(n)));
    if (i < 0) return;
    this.used.add(i);
    const r = this.rules[i]!;
    void clock.sleep(600).then(async () => {
      if (line.over) return;
      if (r.press) line.press(r.press);
      // Repeats, like anyone on a silent line, until somebody speaks.
      const quiet = this.heard.length;
      for (let n = r.times ?? 1; r.say && n > 0 && (n === (r.times ?? 1) || this.heard.length === quiet); n--) { await this.say(r.say, line); if (n > 1) await clock.sleep(4_000); }
      if (r.hangup) line.hangup();
    });
  }
  async say(text: string, line = this.line!) {
    line.partial(text);
    await clock.sleep(speechMs(text));
    if (line.over) return;
    this.said.push(text);
    this.onLine?.('says', text);
    line.receive(text);
  }
}

/** A business with its own behaviour, for the cases the practice line does not cover. */
export class Business implements Person {
  line: Line | null = null;
  heard: string[] = [];
  keys = '';
  calls = 0;
  private waiting: (() => void)[] = [];
  constructor(private script: (b: Business, call: number) => Promise<void>) {}
  answered(line: Line) { this.line = line; this.keys = ''; this.heard = []; this.calls++; void this.script(this, this.calls).catch(() => {}); }
  hear(text: string) { this.heard.push(text); this.wake(); }
  digits(d: string) { this.keys += d; this.wake(); }
  hungUp() { this.wake(); }
  private wake() { for (const w of this.waiting.splice(0)) w(); }
  async say(...lines: string[]) {
    const line = this.line!;
    // Opening the socket takes real time, which 20 times normal speed would turn into a lost greeting.
    for (const stop = Date.now() + 2_000; !line.heard && !line.over && Date.now() < stop;) await new Promise((r) => setTimeout(r, 5));
    for (const text of lines) {
      for (const until = clock.ms() + speechMs(text); clock.ms() < until;) {
        if (line.over) throw new Error('hung up');
        line.partial(text);
        await clock.sleep(Math.min(400, until - clock.ms()));
      }
      line.receive(text);
      await clock.sleep(300);
    }
  }
  private async when(test: () => boolean) {
    const line = this.line!;
    while (!test()) { if (line.over) throw new Error('hung up'); await new Promise<void>((r) => this.waiting.push(r)); }
  }
  /** Waits for a key, forgetting any pressed before. */
  async key() { await this.when(() => this.keys.length > 0); const k = this.keys; this.keys = ''; return k; }
  /** Waits until the caller says something matching. */
  async hears(re: RegExp) { let at = 0; await this.when(() => { while (at < this.heard.length) if (re.test(this.heard[at++]!)) return true; return false; }); }
  wait = (ms: number) => clock.sleep(ms);
  hangup() { this.line?.hangup(); }
}
