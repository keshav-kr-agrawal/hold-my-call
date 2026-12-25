import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import Fastify, { LogController, type FastifyReply, type FastifyRequest } from 'fastify';
import formbody from '@fastify/formbody';
import { WebSocketServer } from 'ws';
import { timezones } from 'libphonenumber-geo-carrier';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { clock } from '../clock.js';
import type { Config } from '../config.js';
import { Vault, safeEqual } from '../crypto.js';
import type { Db } from '../db/index.js';
import { Repo } from '../db/repo.js';
import { Brain } from '../brain/llm.js';
import { guessIntent } from '../brain/intake.js';
import { AgentSession } from '../calls/agent.js';
import { IntakeSession } from '../calls/intake.js';
import { Switchboard } from '../calls/switchboard.js';
import { RepSession } from '../mock/rep.js';
import { businessTwiml } from '../mock/business.js';
import type { Telephony } from '../telephony/types.js';
import { signedByTwilio } from '../telephony/twilio.js';
import { HoldListener } from '../telephony/audio.js';
import { el, relay, twiml } from '../telephony/twiml.js';
import { RATES, billedMinutes, dollars, outboundRate } from '../domain/money.js';
import { isOver } from '../domain/state.js';
import { maskPhone } from '../domain/phone.js';
import type { Errand } from '../domain/types.js';
import * as pages from './pages.js';

type Form = Record<string, string>;
const require = createRequire(import.meta.url);
const ASSETS: Record<string, [string, string]> = {
  'site.css': ['text/css', ''], 'console.js': ['text/javascript', ''], 'icon.svg': ['image/svg+xml', ''], 'hold.mp3': ['audio/mpeg', ''],
  'archivo.woff2': ['font/woff2', '@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2'],
  'courier.woff2': ['font/woff2', '@fontsource/courier-prime/files/courier-prime-latin-400-normal.woff2'],
  'courier-bold.woff2': ['font/woff2', '@fontsource/courier-prime/files/courier-prime-latin-700-normal.woff2'],
};

export async function buildApp(o: { cfg: Config; db: Db; phone: Telephony; brain?: Brain }) {
  const { cfg, db, phone } = o;
  const app = Fastify({ trustProxy: true, logger: { level: cfg.LOG_LEVEL, redact: ['req.headers.authorization'] }, logController: new LogController({ disableRequestLogging: true }) });
  const vault = new Vault(cfg.ENCRYPTION_KEY);
  const repo = new Repo(db, vault);
  const log = app.log as any;
  const brain = o.brain ?? new Brain(cfg, log);
  const sb = new Switchboard({ cfg, repo, phone, brain, vault, log });
  const pub = (p: string) => `${cfg.PUBLIC_URL}${p}`;

  await app.register(formbody);
  app.addHook('onSend', async (_req, reply) => {
    reply.headers({
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    });
  });

  /* ---------- static ---------- */
  for (const [name, [type, pkg]] of Object.entries(ASSETS)) {
    const file = pkg ? require.resolve(pkg) : new URL(`../../assets/${name}`, import.meta.url);
    let body: Buffer | null = null;
    app.get(`/assets/${name}`, async (_req, reply) => {
      body ??= await readFile(file);
      return reply.type(type).header('cache-control', 'public, max-age=3600').send(body);
    });
  }
  app.get('/healthz', async () => { await db.query('select 1'); return { ok: true }; });

  /* ---------- Twilio ---------- */
  await app.register(async (t) => {
    t.addHook('preHandler', async (req, reply) => {
      const ok = signedByTwilio(cfg.TWILIO_AUTH_TOKEN, req.headers['x-twilio-signature'] as string, pub(req.raw.url!), (req.body ?? {}) as Form);
      if (!ok) { log.warn({ path: req.url.split('?')[0] }, 'rejected a request Twilio did not sign'); return reply.code(403).send('Forbidden'); }
    });
    const xml = (reply: FastifyReply, body: string) => reply.type('text/xml').send(body);
    const e = (req: FastifyRequest) => String((req.query as Form).e ?? '');
    const b = (req: FastifyRequest) => (req.body ?? {}) as Form;

    t.post('/twilio/intake', async (req, reply) => xml(reply, twiml(relay({
      socket: sb.socket('/ws/intake'), action: pub('/twilio/intake-done'), params: { sig: vault.sign(`intake:${b(req).CallSid}`) },
      dtmf: true, partials: true, turnDetection: true, hints: ['practice line', 'Northwind', 'account number', 'press pound'],
      voiceProvider: cfg.AGENT_VOICE_PROVIDER, voice: cfg.AGENT_VOICE,
    }))));
    t.post('/twilio/intake-done', async (req, reply) => {
      const leg = await repo.leg(b(req).CallSid ?? '');
      const user = leg ? (await repo.errand(leg.errandId))?.userId : /^\+\d{8,15}$/.test(b(req).From ?? '') ? (await repo.userByPhone(b(req).From!)).id : null;
      await repo.charge({ errandId: leg?.errandId, legId: leg?.id, userId: user, kind: 'relay', units: billedMinutes(Number(b(req).SessionDuration ?? 0)), unitPrice: RATES.relay });
      return xml(reply, twiml(el('Hangup')));
    });
    t.post('/twilio/intake-status', async (req, reply) => {
      const leg = await repo.leg(b(req).CallSid ?? '');
      if (leg) await repo.legEnded(leg.callSid, b(req).CallStatus ?? 'completed');
      await repo.charge({ errandId: leg?.errandId, legId: leg?.id, userId: leg ? (await repo.errand(leg.errandId))?.userId : null, kind: 'voice', units: billedMinutes(Number(b(req).CallDuration ?? 0)), unitPrice: RATES.inbound });
      return reply.code(204).send();
    });
    t.post('/twilio/agent', async (req, reply) => { await repo.legAnswered(b(req).CallSid ?? ''); return xml(reply, await sb.agentTwiml(e(req))); });
    t.post('/twilio/agent-done', async (req, reply) => xml(reply, await sb.agentDone(e(req), b(req))));
    t.post('/twilio/user', async (req, reply) => xml(reply, await sb.userTwiml(e(req))));
    const hook = (path: string, fn: (id: string, body: Form) => Promise<unknown>) => t.post(path, async (req, reply) => { await fn(e(req), b(req)); return reply.code(204).send(); });
    hook('/twilio/status/target', (id, body) => sb.onStatus('target', id, body));
    hook('/twilio/status/user', (id, body) => sb.onStatus('user', id, body));
    hook('/twilio/amd', (id, body) => sb.onAmd(id, body));
    hook('/twilio/room', (id, body) => sb.onRoom(id, body));
    hook('/twilio/recording', (id, body) => sb.onRecording(id, body));
    hook('/twilio/transcript', (id, body) => sb.onTranscript(id, body));

    if (cfg.MOCK_NUMBER) {
      t.post('/mock/voice', async (req, reply) => xml(reply, businessTwiml(cfg, vault, req.query as Form, b(req).Digits)));
      t.post('/mock/done', async (req, reply) => {
        await repo.charge({ kind: 'relay', units: billedMinutes(Number(b(req).SessionDuration ?? 0)), unitPrice: RATES.relay });
        return xml(reply, twiml(el('Hangup')));
      });
      t.post('/mock/status', async (req, reply) => { await repo.charge({ kind: 'voice', units: billedMinutes(Number(b(req).CallDuration ?? 0)), unitPrice: RATES.inbound }); return reply.code(204).send(); });
    }
  });

  /* ---------- sockets ---------- */
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  const sockets: Record<string, (ws: import('ws').WebSocket) => void> = {
    '/ws/intake': (ws) => void new IntakeSession(ws, sb),
    '/ws/agent': (ws) => void new AgentSession(ws, sb),
    ...(cfg.MOCK_NUMBER ? { '/ws/rep': (ws: import('ws').WebSocket) => void new RepSession(ws, sb) } : {}),
    ...(cfg.HOLD_AUDIO ? { '/ws/audio': (ws: import('ws').WebSocket) => {
      let id = '';
      const ears = new HoldListener((s) => { if (s !== 'speech') sb.background(sb.agents.get(id)?.holdSounds(s) ?? Promise.resolve()); });
      ws.on('error', () => {});
      ws.on('message', (raw) => {
        try {
          const m = JSON.parse(raw.toString());
          if (m.event === 'start') { const p = m.start?.customParameters ?? {}; if (vault.verify(`audio:${p.e}`, p.sig ?? '')) id = p.e; else ws.close(1008); }
          if (m.event === 'media' && id) ears.feed(Buffer.from(m.media.payload, 'base64'));
        } catch { /* one bad frame is not worth a call */ }
      });
    } } : {}),
  };
  app.server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? '').split('?')[0]!;
    const open = sockets[path];
    const host = cfg.PUBLIC_URL.replace(/^https?:\/\//, '');
    const sig = req.headers['x-twilio-signature'] as string | undefined;
    // Twilio signs the wss URL. Some edges have added a trailing slash or signed the https form, so accept those spellings.
    const signed = ['wss', 'https', 'ws', 'http'].some((s) => ['', '/'].some((end) => signedByTwilio(cfg.TWILIO_AUTH_TOKEN, sig, `${s}://${host}${req.url}${end}`, {})));
    if (!open || !signed) { if (open) log.warn({ path }, 'rejected an unsigned socket'); socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      let alive = true;
      ws.on('pong', () => { alive = true; });
      const beat = setInterval(() => { if (!alive) return ws.terminate(); alive = false; ws.ping(); }, 20_000);
      ws.on('close', () => clearInterval(beat));
      open(ws);
    });
  });

  /* ---------- public pages ---------- */
  const html = (reply: FastifyReply, body: string) => reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(body);
  app.get('/', async (_req, reply) => html(reply, pages.landing(cfg)));

  const attempts = new Map<string, { n: number; until: number }>();
  const tooMany = (key: string, max: number) => {
    const now = Date.now();
    if (attempts.size > 5_000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
    const a = attempts.get(key);
    if (!a || a.until < now) { attempts.set(key, { n: 1, until: now + 600_000 }); return false; }
    return ++a.n > max;
  };
  app.post('/lookup', async (req, reply) => {
    const { code = '', last4 = '' } = (req.body ?? {}) as Form;
    if (tooMany(`ip:${req.ip}`, 8) || tooMany('everyone', 200)) return html(reply.code(429), pages.landing(cfg, { notice: 'Too many tries. Wait ten minutes, then try again.' }));
    const found = await repo.errandByCode(code.replace(/\D/g, ''), last4.replace(/\D/g, ''));
    if (!found) return html(reply.code(404), pages.landing(cfg, { notice: 'No report matches that code and phone. Check both and try again.' }));
    return reply.redirect(`/r/${found.token}`, 303);
  });

  const load = async (e: Errand): Promise<pages.ReportData> => {
    const user = await repo.user(e.userId);
    const brief = await repo.brief(e.briefId);
    const parsed = parsePhoneNumberFromString(user.phone);
    const zones = parsed ? await timezones(parsed as any).catch(() => null) : null;
    return {
      errand: e, brief, phone: user.phone, report: await repo.report(e.id), legs: await repo.legs(e.id), lines: await repo.transcript(e.id),
      menus: await repo.menuNodes(e.id), holds: await repo.holds(e.id), handoff: (await repo.handoffs(e.id)).at(-1) ?? null, zone: zones?.length === 1 ? zones[0]! : 'UTC',
    };
  };
  type R = { Params: { token: string }; Querystring: { did?: string } };
  const withErrand = (fn: (e: Errand, req: FastifyRequest<R>, reply: FastifyReply) => Promise<unknown>) => async (req: FastifyRequest<R>, reply: FastifyReply) => {
    const e = await repo.errandByToken(req.params.token);
    if (!e) return html(reply.code(404), pages.landing(cfg, { notice: 'That report does not exist, or the link is incomplete.' }));
    return fn(e, req, reply);
  };
  const DID: Record<string, string> = {
    remind: 'I will text you about this tomorrow. I will not call them unless you ask.', keep: 'The recording will be kept.', stop: 'The call has been stopped.',
    unsent: 'Your reminder is set, but text messages are turned off on this line, so note it down yourself too.',
  };
  app.get<R>('/r/:token', withErrand(async (e, req, reply) => html(reply, pages.report(await load(e), cfg, req.query.did ? DID[req.query.did] : undefined))));
  app.get<R>('/r/:token/transcript.txt', withErrand(async (e, _req, reply) => reply.type('text/plain; charset=utf-8').header('content-disposition', 'attachment; filename="call-transcript.txt"').send(pages.transcriptText(await load(e)))));
  app.get<R>('/r/:token/recording', withErrand(async (e, req, reply) => {
    const leg = (await repo.legs(e.id)).find((l) => l.recordingSid && l.recordingUrl);
    if (!leg) return reply.code(404).send('No recording');
    const r = await phone.fetchRecording(leg.recordingSid!, req.headers.range);
    if (!r.body || r.status >= 400) return reply.code(502).send('The recording is not available right now.');
    return reply.code(r.status).headers({ ...r.headers, 'cache-control': 'private, no-store' }).send(Readable.fromWeb(r.body as any));
  }));
  app.post<R>('/r/:token/again', withErrand(async (e, _req, reply) => {
    const brief = await repo.brief(e.briefId);
    const v = await sb.check(e.userId, brief.target);
    if (!v.ok) return html(reply.code(409), pages.report(await load(e), cfg, v.say));
    const { errand } = await sb.submit(brief, 'user');
    return reply.redirect(`/r/${errand.token}`, 303);
  }));
  app.post<R>('/r/:token/remind', withErrand(async (e, _req, reply) => {
    await repo.remind(e.id, new Date(clock.ms() + 86_400_000));
    return reply.redirect(`/r/${e.token}?did=${cfg.SMS ? 'remind' : 'unsent'}`, 303);
  }));
  app.post<R>('/r/:token/keep', withErrand(async (e, _req, reply) => { await repo.dispute(e.id); await repo.audit('user', 'recording.keep', 'errand', e.id); return reply.redirect(`/r/${e.token}?did=keep`, 303); }));
  app.post<R>('/r/:token/stop', withErrand(async (e, _req, reply) => { if (!isOver(e.status)) await sb.kill(e.id, 'user'); return reply.redirect(`/r/${e.token}?did=stop`, 303); }));

  /* ---------- operator ---------- */
  const spendNow = async (e: Errand): Promise<number> => {
    let cents = e.spendCents;
    for (const l of await repo.legs(e.id)) if (!l.endedAt && l.answeredAt) cents += billedMinutes((clock.ms() - new Date(l.answeredAt).getTime()) / 1000) * ((l.direction === 'inbound' ? RATES.inbound : outboundRate(cfg, l.to)) + (l.role === 'bridge' || e.status === 'connected' ? 0 : RATES.relay));
    return cents;
  };
  const LATENCY: [string, string, number][] = [['Menu heard to key pressed', 'menu_to_digit_ms', 1500], ['Person heard to your phone dialled', 'human_to_bridge_ms', 5000], ['Person heard to you on the line', 'human_to_user_ms', 25_000], ['Handing off a call, start to finish', 'intake_ms', 40_000]];
  const consoleData = async (): Promise<pages.ConsoleData> => {
    const live = await Promise.all((await repo.openErrands()).map(async (e) => {
      const b = await repo.brief(e.briefId);
      return {
        id: e.id, token: e.token, status: e.status, label: b.targetLabel, number: b.target, user: maskPhone((await repo.user(e.userId)).phone), need: b.need, attempts: e.attempts,
        seconds: e.startedAt ? (clock.ms() - e.startedAt.getTime()) / 1000 : 0, holdSeconds: sb.heldFor(e), spend: await spendNow(e), lines: (await repo.transcript(e.id)).slice(-60),
      };
    }));
    const metrics = (await repo.recentErrands(200)).map((e) => e.metrics);
    return {
      live, spentToday: await repo.spentSince(new Date(clock.ms() - 86_400_000)), cap: cfg.GLOBAL_DAILY_CAP_CENTS,
      latency: LATENCY.map(([name, key, target]) => {
        const v = metrics.map((m) => m[key]).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b);
        const at = (q: number) => (v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))]! : null);
        return { name, target, median: at(0.5), p95: at(0.95), n: v.length };
      }),
    };
  };
  await app.register(async (c) => {
    c.addHook('onRequest', async (req, reply) => {
      const [scheme, value] = (req.headers.authorization ?? '').split(' ');
      const [user = '', ...rest] = scheme === 'Basic' ? Buffer.from(value ?? '', 'base64').toString().split(':') : [];
      const good = safeEqual(user, cfg.CONSOLE_USER) && safeEqual(rest.join(':'), cfg.CONSOLE_PASSWORD);
      if (!good) {
        if (value && tooMany(`console:${req.ip}`, 20)) return reply.code(429).send('Too many tries. Wait ten minutes.');
        return reply.code(401).header('www-authenticate', 'Basic realm="Hold My Call console", charset="UTF-8"').send('Sign in to continue.');
      }
      // The browser attaches the password by itself, so make sure the form was ours.
      if (req.method === 'POST' && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return reply.code(403).send('Forbidden');
    });
    const show = async (reply: FastifyReply, notice?: string) => {
      const recent = await Promise.all((await repo.recentErrands(25)).map(async (e) => ({ e, b: await repo.brief(e.briefId) })));
      return html(reply, pages.consolePage(await consoleData(), { recent, failures: await repo.failuresByNumber(), blocks: await repo.blocklist(), cfg, notice }));
    };
    c.get('/console', async (_req, reply) => show(reply));
    c.get('/console/live', async () => { const d = await consoleData(); return { html: pages.liveCalls(d), n: d.live.length, spent: dollars(d.spentToday) }; });
    c.post<{ Params: { id: string } }>('/console/kill/:id', async (req, reply) => { await sb.kill(req.params.id, 'operator'); return reply.redirect('/console', 303); });
    c.post('/console/block', async (req, reply) => {
      const { number = '', reason = '' } = req.body as Form;
      const p = parsePhoneNumberFromString(number, cfg.DEFAULT_COUNTRY as any);
      if (!p?.isPossible()) return show(reply.code(400), 'That is not a full phone number. Include the country code.');
      await repo.block(p.number, reason.slice(0, 200) || 'Blocked by the operator');
      await repo.audit('operator', 'blocklist.add', 'number', p.number, { reason });
      return reply.redirect('/console', 303);
    });
    c.post('/console/unblock', async (req, reply) => { const n = (req.body as Form).number ?? ''; await repo.unblock(n); await repo.audit('operator', 'blocklist.remove', 'number', n); return reply.redirect('/console', 303); });
    c.post('/console/errand', async (req, reply) => {
      const f = req.body as Form;
      const to = parsePhoneNumberFromString(f.target ?? '', cfg.DEFAULT_COUNTRY as any); const who = parsePhoneNumberFromString(f.phone ?? '', cfg.DEFAULT_COUNTRY as any);
      if (!to?.isPossible() || !who?.isPossible() || !f.need?.trim()) return show(reply.code(400), 'Both numbers and what to ask for are needed.');
      const user = await repo.userByPhone(who.number);
      const v = await sb.check(user.id, to.number);
      if (!v.ok) return show(reply.code(409), v.say);
      const need = f.need.trim().slice(0, 300);
      const brief = await repo.confirmBrief({ userId: user.id, intent: guessIntent(need), need, target: to.number, targetLabel: f.label?.trim().slice(0, 80) || 'the business', identifiers: [], forbidden: [], preferredOutcome: null });
      await sb.submit(brief, 'operator');
      return reply.redirect('/console', 303);
    });
  });

  app.setErrorHandler((err, req, reply) => {
    log.error({ err, path: req.url.split('?')[0] }, 'request failed');
    return reply.code((err as any).statusCode ?? 500).send('Something went wrong. Try again in a moment.');
  });
  // Code 1012 tells Conversation Relay to keep the call up and reconnect to whatever starts next.
  app.addHook('preClose', async () => { for (const ws of wss.clients) ws.close(1012); });
  return { app, sb, repo };
}
