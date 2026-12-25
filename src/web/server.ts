import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import Fastify, { LogController, type FastifyReply, type FastifyRequest } from 'fastify';
import formbody from '@fastify/formbody';
import { WebSocketServer } from 'ws';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { clock } from '../clock.js';
import type { Config } from '../config.js';
import { Vault, safeEqual } from '../crypto.js';
import type { Db } from '../db/index.js';
import { Repo } from '../db/repo.js';
import { Brain } from '../brain/llm.js';
import { guessIntent } from '../brain/intake.js';
import { AgentSession } from '../calls/agent.js';
import { CheckSession } from '../calls/check.js';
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
import { maskPhone, showPhone, zoneOf } from '../domain/phone.js';
import { SHORT_CODES } from '../domain/policy.js';
import { redact, secretIn } from '../domain/secrets.js';
import { UNNAMED, type DraftBody, type Errand, type Promised } from '../domain/types.js';

import * as pages from './pages/index.js';

type Form = Record<string, string>;
const require = createRequire(import.meta.url);
const ASSETS: Record<string, [string, string]> = {
  'site.css': ['text/css', ''], 'site.js': ['text/javascript', ''], 'share.png': ['image/png', ''], 'icon-180.png': ['image/png', ''], 'icon.svg': ['image/svg+xml', ''], 'hold.mp3': ['audio/mpeg', ''],
  'archivo.woff2': ['font/woff2', '@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2'],
  'courier.woff2': ['font/woff2', '@fontsource/courier-prime/files/courier-prime-latin-400-normal.woff2'],
  'courier-bold.woff2': ['font/woff2', '@fontsource/courier-prime/files/courier-prime-latin-700-normal.woff2'],
};

export async function buildApp(o: { cfg: Config; db: Db; phone: Telephony; brain?: Brain }) {
  const { cfg, db, phone } = o;
  const app = Fastify({ trustProxy: (_addr: string, hop: number) => hop < 1, logger: { level: cfg.LOG_LEVEL, redact: ['req.headers.authorization'] }, logController: new LogController({ disableRequestLogging: true }) });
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
      ...(cfg.PUBLIC_URL.startsWith('https:') ? { 'strict-transport-security': 'max-age=31536000' } : {}),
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

    const p = (req: FastifyRequest) => String((req.query as Form).p ?? '');
    t.post('/twilio/check', async (req, reply) => xml(reply, await sb.checkTwiml(p(req))));
    t.post('/twilio/check-done', async (req, reply) => {
      const about = await repo.promise(p(req));
      const of = about && await repo.errand(about.errandId);
      await repo.charge({ errandId: of?.id, userId: of?.userId, kind: 'relay', units: billedMinutes(Number(b(req).SessionDuration ?? 0)), unitPrice: RATES.relay });
      return xml(reply, twiml(el('Hangup')));
    });
    t.post('/twilio/status/check', async (req, reply) => { await sb.onCheckStatus(p(req), b(req)); return reply.code(204).send(); });
    t.post('/twilio/check-amd', async (req, reply) => { await sb.onCheckAmd(p(req), b(req)); return reply.code(204).send(); });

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
    '/ws/check': (ws) => void new CheckSession(ws, sb),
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
  const visitor = (req: FastifyRequest) => (cfg.FLY_APP_NAME && String(req.headers['fly-client-ip'] ?? '')) || req.ip;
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
    if (tooMany(`ip:${visitor(req)}`, 8) || tooMany('everyone', 1000)) return html(reply.code(429), pages.landing(cfg, { notice: 'Too many tries. Wait ten minutes, then try again.' }));
    const digits = code.replace(/\D/g, '');
    const found = digits.length === 6 ? await repo.errandByCode(digits, last4.replace(/\D/g, '')) : null;
    if (!found) return html(reply.code(404), pages.landing(cfg, { notice: 'No report matches that code and phone. Check both and try again.' }));
    remember(req, reply, found.token);
    return reply.redirect(`/r/${found.token}`, 303);
  });

  /* ---------- handing over a call on the website ---------- */
  /** Which reports this browser started. The tokens are the keys, so the list needs no other secret. */
  const mine = (req: FastifyRequest) => (/(?:^|;\s*)calls=([^;]*)/.exec(req.headers.cookie ?? '')?.[1] ?? '').split('.').filter((t) => /^[\w-]{32}$/.test(t)).slice(0, 40);
  const setMine = (reply: FastifyReply, tokens: string[]) => reply.header('set-cookie', `calls=${tokens.join('.')}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${tokens.length ? 180 * 86_400 : 0}${cfg.PUBLIC_URL.startsWith('https:') ? '; Secure' : ''}`);
  const remember = (req: FastifyRequest, reply: FastifyReply, token: string) => setMine(reply, [token, ...mine(req).filter((t) => t !== token)].slice(0, 40));

  app.get<{ Querystring: { edit?: string } }>('/', async (req, reply) => {
    const d = req.query.edit ? await repo.draftByToken(req.query.edit) : null;
    return html(reply, pages.landing(cfg, d && !d.errandId ? { form: { values: { ...d.body, target: d.body.practice ? '' : showPhone(d.body.target), label: d.body.practice ? '' : d.body.label }, errors: {}, edit: d.token } } : {}));
  });
  app.post('/start', async (req, reply) => {
    const f = (req.body ?? {}) as Form;
    const text = (k: string, max: number) => (f[k] ?? '').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().slice(0, max);
    const practice = f.who === 'practice' && !!cfg.MOCK_NUMBER;
    const typed: DraftBody = { practice, target: text('target', 40), label: text('label', 60), need: text('need', 300), avoid: text('avoid', 200), name: text('name', 60), account: text('account', 40) };
    const errors: pages.FormErrors = {};
    const phone = practice ? null : parsePhoneNumberFromString(typed.target, cfg.DEFAULT_COUNTRY as any);
    const target = practice ? cfg.MOCK_NUMBER! : phone?.isPossible() ? phone.number : null;
    if (!practice && SHORT_CODES.has(typed.target.replace(/\D/g, ''))) errors.target = 'I cannot call emergency or short numbers. Call that one yourself.';
    else if (!target) errors.target = typed.target ? 'That is not a full phone number. Include the area code, and the country code outside your own.' : 'Which number should I call?';
    else { const v = await sb.checkTarget(target); if (!v.ok) errors.target = v.outcome === 'outside_hours' ? 'It is outside normal hours where that number is. Try again in their daytime.' : v.say.replace(/ Say practice line.*$/, ' Choose the practice line above to try it.'); }
    if (typed.need.length < 4) errors.need = 'Tell me what you need, such as “cancel my broadband”.';
    for (const k of ['need', 'avoid', 'account', 'name'] as const) {
      const digits = typed[k].replace(/[ -]/g, '');
      const secret = k === 'avoid' ? null : secretIn(typed[k]);
      if (redact(typed[k]) !== typed[k] || /\d{13,}/.test(digits)) errors[k] = 'That looks like a card number. Take it out. I never pass those on.';
      else if (secret && /\d{3}/.test(digits)) errors[k] = `That looks like a ${secret}. Take it out, and give it yourself once you are connected.`;
    }
    if (!Object.keys(errors).length && (tooMany(`start:${visitor(req)}`, 20) || tooMany('start:everyone', 600))) errors.need = 'Too many requests from here. Wait ten minutes, then try again.';
    if (Object.keys(errors).length) return html(reply.code(422), pages.landing(cfg, { form: { values: typed, errors, edit: f.edit } }));
    // A slip that was changed replaces the one before it, whose code must not start a call any more.
    if (/^[\w-]{32}$/.test(f.edit ?? '')) await repo.dropDraft(f.edit!);
    const d = await repo.createDraft({ ...typed, target: target!, label: practice ? 'Northwind Broadband' : typed.label }, 30);
    return reply.redirect(`/start/${d.token}`, 303);
  });
  type S = { Params: { token: string } };
  /** Where a draft has got to: still waiting, now a call, or gone. */
  const progress = async (token: string) => {
    const d = await repo.draftByToken(token);
    if (!d) return null;
    const e = d.errandId ? await repo.errand(d.errandId) : null;
    return { d, e, expired: !e && d.expiresAt.getTime() < clock.ms() };
  };
  app.get<S>('/start/:token', async (req, reply) => {
    const p = await progress(req.params.token);
    if (p?.e) { remember(req, reply, p.e.token); return reply.redirect(`/r/${p.e.token}`, 303); }
    if (!p || p.expired) return html(reply.code(410), pages.message(cfg, 'That code has run out', 'Codes work for 30 minutes. Nobody was called. Write it again and I will give you a new one.'));
    return html(reply, pages.confirm(cfg, p.d));
  });
  // Coming back through /start sets the cookie on the way to the report.
  app.get<S>('/start/:token/state', async (req, reply) => { const p = await progress(req.params.token); reply.header('cache-control', 'no-store'); return { go: !p || p.e || p.expired ? `/start/${req.params.token}` : null }; });
  app.get('/calls', async (req, reply) => {
    const list = [];
    for (const t of mine(req)) { const e = await repo.errandByToken(t); if (e) { const b = await repo.brief(e.briefId); list.push({ e, label: b.targetLabel === UNNAMED ? showPhone(b.target) : b.targetLabel, need: b.need, zone: await zoneOf((await repo.user(e.userId)).phone) }); } }
    return html(reply, pages.calls(cfg, list.sort((a, b) => b.e.createdAt.getTime() - a.e.createdAt.getTime())));
  });
  app.post('/calls/clear', async (_req, reply) => { setMine(reply, []); return reply.redirect('/calls', 303); });
  app.get('/privacy', async (_req, reply) => html(reply, pages.privacy(cfg)));
  app.get('/terms', async (_req, reply) => html(reply, pages.terms(cfg)));
  app.get('/robots.txt', async (_req, reply) => reply.type('text/plain').send(`User-agent: *\nDisallow: /r/\nDisallow: /s/\nDisallow: /start/\nDisallow: /console\nSitemap: ${cfg.PUBLIC_URL}/sitemap.xml\n`));
  app.get('/sitemap.xml', async (_req, reply) => reply.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/', '/privacy', '/terms'].map((p) => `<url><loc>${pub(p)}</loc></url>`).join('')}</urlset>`));

  const load = async (e: Errand): Promise<pages.ReportData> => {
    const user = await repo.user(e.userId);
    const brief = await repo.brief(e.briefId);
    const promises = await repo.promises(e.id);
    const chases: Record<string, string> = {};
    const quoted = new Set<string>();
    for (const p of promises) if (p.chasedBy) {
      const c = (await repo.errand(p.chasedBy))!;
      if (c.code) chases[c.id] = c.token;
      if (await sb.quoted(p)) quoted.add(p.id);
    }
    const trail = await Promise.all((await repo.trailBefore(e.id)).map(async (p) => ({ p, token: await repo.errand(p.errandId).then((x) => (x!.code ? x!.token : '')) })));
    return {
      promises, trail, chases, quoted, ringing: promises.find((p) => sb.isAsking(e.userId, p))?.id, shareUrl: pub(sharePath(e)), errand: e,
      soon: !!e.endedAt && clock.ms() - e.endedAt.getTime() < 300_000 && !trail.length && sb.hurries(brief) && promises.some((p) => p.dated && (p.status === 'waiting' || p.status === 'broken') && !p.chasedBy), brief, phone: user.phone, report: await repo.report(e.id), legs: await repo.legs(e.id), lines: await repo.transcript(e.id),
      menus: await repo.menuNodes(e.id), holds: await repo.holds(e.id), handoff: (await repo.handoffs(e.id)).at(-1) ?? null, zone: await zoneOf(user.phone), now: clock.ms(),
    };
  };
  const sendTranscript = async (e: Errand, reply: FastifyReply) => reply.type('text/plain; charset=utf-8').header('content-disposition', 'attachment; filename="call-transcript.txt"').send(pages.transcriptText(await load(e)));
  const playRecording = async (e: Errand, req: FastifyRequest<any>, reply: FastifyReply) => {
    const leg = (await repo.legs(e.id)).find((l) => l.recordingSid && l.recordingUrl);
    if (!leg) return reply.code(404).send('No recording');
    const r = await phone.fetchRecording(leg.recordingSid!, req.headers.range);
    if (!r.body || r.status >= 400) return reply.code(502).send('The recording is not available right now.');
    return reply.code(r.status).headers({ ...r.headers, 'cache-control': 'private, no-store' }).send(Readable.fromWeb(r.body as any));
  };
  /** What "Share" gives out: the report to read and hear, without the buttons. The full link can call people and delete things. */
  const sharePath = (e: Errand) => `/s/${e.id}.${vault.sign(`share:${e.id}`)}`;
  const shared = async (key: string) => {
    const [id = '', sig = ''] = key.split('.');
    const e = vault.verify(`share:${id}`, sig) ? await repo.errand(id) : null;
    return e?.code ? e : null;
  };
  app.get<{ Params: { key: string } }>('/s/:key', async (req, reply) => {
    const e = await shared(req.params.key);
    if (!e) return html(reply.code(404), pages.message(cfg, 'No report here', 'The link is incomplete, or the call was deleted.'));
    return html(reply, pages.report({ ...(await load(e)), shared: sharePath(e) }, cfg));
  });
  app.get<{ Params: { key: string } }>('/s/:key/recording', async (req, reply) => { const e = await shared(req.params.key); return e ? playRecording(e, req, reply) : reply.code(404).send('No recording'); });
  app.get<{ Params: { key: string } }>('/s/:key/transcript.txt', async (req, reply) => { const e = await shared(req.params.key); return e ? sendTranscript(e, reply) : reply.code(404).send('No transcript'); });
  type R = { Params: { token: string }; Querystring: { did?: string } };
  const withErrand = (fn: (e: Errand, req: FastifyRequest<R>, reply: FastifyReply) => Promise<unknown>) => async (req: FastifyRequest<R>, reply: FastifyReply) => {
    const e = await repo.errandByToken(req.params.token);
    if (!e) return html(reply.code(404), pages.message(cfg, 'No report here', 'The link is incomplete, or the call was deleted.'));
    return fn(e, req, reply);
  };
  const DID: Record<string, string> = {
    remind: 'I will text you about this tomorrow. I will not call them unless you ask.', keep: 'The recording will be kept.', stop: 'The call has been stopped.',
    chasing: 'You said it did not happen, so I am calling them back.', early: 'They still have time. You can say it did not happen once the day has passed.', notnow: 'I cannot ring you just now. Try again when your current call has ended.',
    unsent: 'Your reminder is set, but text messages are turned off on this line, so note it down yourself too.',
  };
  app.get<R>('/r/:token', withErrand(async (e, req, reply) => {
    if (!mine(req).includes(e.token)) remember(req, reply, e.token);
    return html(reply, pages.report(await load(e), cfg, req.query.did ? DID[req.query.did] : undefined, req.query.did === 'ringing'));
  }));
  const open = (d: pages.ReportData) => d.promises.some((p) => p.status === 'waiting' || (p.status === 'broken' && !p.chasedBy));
  app.get<R>('/r/:token/live', withErrand(async (e, req, reply) => {
    const d = await load(e);
    const done = isOver(e.status);
    reply.header('cache-control', 'no-store');
    // The summary and the recording land a little after the call ends, so keep looking for a while.
    return { html: pages.reportBody(d, cfg).s, title: /<title>([^<]*)/.exec(pages.report(d, cfg))![1]!.replace(/&#39;/g, "'").replace(/&amp;/g, '&'), done,
      // While your phone rings about a promise, wait for what you say. If it starts a call, the page goes there.
      go: Object.values(d.chases)[0] && `${Object.values(d.chases)[0]}?did=chasing`, settled: 'ring' in req.query || d.soon ? !open(d) : done && clock.ms() - e.endedAt!.getTime() > 45_000 };
  }));
  app.get<R>('/r/:token/delete', withErrand(async (e, _req, reply) => {
    if (!isOver(e.status)) return reply.redirect(`/r/${e.token}`, 303);
    const b = await repo.brief(e.briefId);
    return html(reply, pages.confirmDelete(cfg, e.token, b.targetLabel));
  }));
  app.post<R>('/r/:token/delete', withErrand(async (e, req, reply) => {
    if (!(await sb.erase(e.id))) return reply.redirect(`/r/${e.token}`, 303);
    setMine(reply, mine(req).filter((t) => t !== e.token));
    return html(reply, pages.message(cfg, 'Deleted', 'The recording, the transcript and your request are gone.'));
  }));
  app.get<R>('/r/:token/transcript.txt', withErrand((e, _req, reply) => sendTranscript(e, reply)));
  app.get<R>('/r/:token/recording', withErrand(playRecording));

  const labelOf = (b: { targetLabel: string; target: string }) => (b.targetLabel === UNNAMED ? showPhone(b.target) : b.targetLabel);
  app.get<R>('/r/:token/again', withErrand(async (e, _req, reply) => {
    if (!isOver(e.status)) return reply.redirect(`/r/${e.token}`, 303);
    const brief = await repo.brief(e.briefId);
    return html(reply, pages.confirmCall(cfg, { token: e.token, action: `/r/${e.token}/again`, label: labelOf(brief), need: brief.need.replace(/[.\s]+$/, '') }));
  }));
  /** A promise belongs to one report, and only that report's link can touch it. */
  type P = { Params: { token: string; id: string; what: string } };
  const early = (p: Promised, b: { target: string }) => p.dated && p.dueAt.getTime() > clock.ms() && b.target !== cfg.MOCK_NUMBER;
  const withPromise = (fn: (p: Promised, e: Errand, req: FastifyRequest<P>, reply: FastifyReply) => Promise<unknown>) => withErrand(async (e, req, reply) => {
    const p = await repo.promise((req.params as unknown as P['Params']).id);
    if (!p || p.errandId !== e.id) return reply.redirect(`/r/${e.token}`, 303);
    return fn(p, e, req as unknown as FastifyRequest<P>, reply);
  });
  app.get<R>('/r/:token/promise/:id/chase', withPromise(async (p, e, _req, reply) => {
    if (await sb.quoted(p) || early(p, await repo.brief(e.briefId))) return reply.redirect(`/r/${e.token}`, 303);
    return html(reply, pages.confirmCall(cfg, { token: e.token, action: `/r/${e.token}/promise/${p.id}/chase`, label: labelOf(await repo.brief(e.briefId)), line: (await sb.chaseLine(p)).line }));
  }));
  app.post<R>('/r/:token/promise/:id/:what', withPromise(async (p, e, req, reply) => {
    const what = req.params.what;
    const back = (did = '') => reply.redirect(`/r/${e.token}${did && `?did=${did}`}`, 303);
    if (what === 'chase') {
      if (early(p, await repo.brief(e.briefId))) return back('early');
      const { errand, verdict } = await sb.chase(p.id, 'user');
      if (!verdict.ok || !errand) return html(reply.code(409), pages.report(await load(e), cfg, verdict.ok ? undefined : verdict.say));
      remember(req, reply, errand.token);
      return reply.redirect(`/r/${errand.token}`, 303);
    }
    if (p.chasedBy) return back();
    // Nobody has broken a promise before its day.
    if (what === 'broken' && early(p, await repo.brief(e.briefId))) return back('early');
    if (what === 'ask' && (await repo.brief(e.briefId)).target === cfg.MOCK_NUMBER) return back((await sb.checkOn(p.id)) ? 'ringing' : 'notnow');
    if (what === 'kept' || what === 'broken' || what === 'dropped' || what === 'waiting') {
      if (what === 'waiting') await repo.reopenPromise(p.id, cfg.CHECK_BACK); else await repo.settlePromise(p.id, what);
      await repo.audit('user', `promise.${what}`, 'promise', p.id);
    }
    return back();
  }));
  app.post<R>('/r/:token/again', withErrand(async (e, req, reply) => {
    const brief = await repo.brief(e.briefId);
    const v = await sb.check(e.userId, brief.target);
    if (!v.ok) return html(reply.code(409), pages.report(await load(e), cfg, v.say));
    // If this was a call back that reached nobody, the next one is still about that promise.
    const behind = await repo.promiseBehind(e.id);
    if (behind && !(await sb.quoted(behind))) {
      const { errand } = await sb.chase(behind.id, 'user');
      if (errand) { remember(req, reply, errand.token); return reply.redirect(`/r/${errand.token}`, 303); }
    }
    const { errand } = await sb.submit(brief, 'user');
    remember(req, reply, errand.token);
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
  const liveNow = async (): Promise<pages.Live[]> => Promise.all((await repo.openErrands()).map(async (e) => {
    const b = await repo.brief(e.briefId);
    return {
      id: e.id, token: e.token, status: e.status, label: b.targetLabel, number: b.target, user: maskPhone((await repo.user(e.userId)).phone), need: b.need, attempts: e.attempts,
      seconds: e.startedAt ? (clock.ms() - e.startedAt.getTime()) / 1000 : 0, holdSeconds: sb.heldFor(e), spend: await spendNow(e), lines: (await repo.transcript(e.id)).slice(-60),
    };
  }));
  const frame = async (notice?: string): Promise<pages.Frame> => ({ live: (await repo.openErrands()).length, spent: await repo.spentSince(new Date(clock.ms() - 86_400_000)), cap: cfg.GLOBAL_DAILY_CAP_CENTS, notice });
  const speed = async (): Promise<pages.Speed[]> => {
    const metrics = (await repo.recentErrands(200)).map((e) => e.metrics);
    return LATENCY.map(([name, key, target]) => {
      const v = metrics.map((m) => m[key]).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b);
      const at = (q: number) => (v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))]! : null);
      return { name, target, median: at(0.5), p95: at(0.95), n: v.length };
    });
  };
  await app.register(async (c) => {
    c.addHook('onRequest', async (req, reply) => {
      const [scheme, value] = (req.headers.authorization ?? '').split(' ');
      const [user = '', ...rest] = scheme === 'Basic' ? Buffer.from(value ?? '', 'base64').toString().split(':') : [];
      const good = safeEqual(user, cfg.CONSOLE_USER) && safeEqual(rest.join(':'), cfg.CONSOLE_PASSWORD);
      if (!good) {
        if (value && tooMany(`console:${visitor(req)}`, 20)) return reply.code(429).send('Too many tries. Wait ten minutes.');
        return reply.code(401).header('www-authenticate', 'Basic realm="Hold My Call console", charset="UTF-8"').send('Sign in to continue.');
      }
      // The browser attaches the password by itself, so make sure the form was ours.
      if (req.method === 'POST' && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return reply.code(403).send('Forbidden');
    });
    const showLive = async (reply: FastifyReply, notice?: string) => html(reply, pages.livePage(await frame(notice), await liveNow(), cfg));
    const showNumbers = async (reply: FastifyReply, notice?: string) => html(reply, pages.numbersPage(await frame(notice), { failures: await repo.failuresByNumber(), kept: await repo.wordKept(), blocks: await repo.blocklist() }));
    c.get('/console', async (_req, reply) => showLive(reply));
    c.get('/console/live', async () => { const f = await frame(); return { html: pages.liveCalls(await liveNow()), n: f.live, spent: dollars(f.spent), share: Math.min(100, (f.spent / Math.max(1, f.cap)) * 100) }; });
    c.get<{ Querystring: { q?: string; show?: string; page?: string } }>('/console/calls', async (req, reply) => {
      const q = String(req.query.q ?? '').slice(0, 80);
      const show = (['all', 'connected', 'missed'] as const).find((x) => x === req.query.show) ?? 'all';
      const n = Math.max(1, Math.min(1000, Math.floor(Number(req.query.page)) || 1));
      const rows = await repo.searchErrands({ q, show, limit: 51, offset: (n - 1) * 50 });
      return html(reply, pages.callsPage(await frame(), { rows: rows.slice(0, 50), q, show, page: n, more: rows.length > 50 }));
    });
    c.get('/console/numbers', async (_req, reply) => showNumbers(reply));
    c.get('/console/speed', async (_req, reply) => html(reply, pages.speedPage(await frame(), { speed: await speed(), outcomes: await repo.outcomesSince(new Date(clock.ms() - 30 * 86_400_000)) })));
    c.get('/console/setup', async (_req, reply) => html(reply, pages.setupPage(await frame(), cfg)));
    c.post<{ Params: { id: string } }>('/console/kill/:id', async (req, reply) => { await sb.kill(req.params.id, 'operator'); return reply.redirect('/console', 303); });
    c.post('/console/block', async (req, reply) => {
      const { number = '', reason = '' } = req.body as Form;
      const p = parsePhoneNumberFromString(number, cfg.DEFAULT_COUNTRY as any);
      if (!p?.isPossible()) return showNumbers(reply.code(400), 'That is not a full phone number. Include the country code.');
      await repo.block(p.number, reason.slice(0, 200) || 'Blocked by the operator');
      await repo.audit('operator', 'blocklist.add', 'number', p.number, { reason });
      return reply.redirect('/console/numbers', 303);
    });
    c.post('/console/unblock', async (req, reply) => { const n = (req.body as Form).number ?? ''; await repo.unblock(n); await repo.audit('operator', 'blocklist.remove', 'number', n); return reply.redirect('/console/numbers', 303); });
    c.post('/console/errand', async (req, reply) => {
      const f = req.body as Form;
      const to = parsePhoneNumberFromString(f.target ?? '', cfg.DEFAULT_COUNTRY as any); const who = parsePhoneNumberFromString(f.phone ?? '', cfg.DEFAULT_COUNTRY as any);
      if (!to?.isPossible() || !who?.isPossible() || !f.need?.trim()) return showLive(reply.code(400), 'Both numbers and what to ask for are needed.');
      const user = await repo.userByPhone(who.number);
      const v = await sb.check(user.id, to.number);
      if (!v.ok) return showLive(reply.code(409), v.say);
      const need = f.need.trim().slice(0, 300);
      const brief = await repo.confirmBrief({ userId: user.id, intent: guessIntent(need), need, target: to.number, targetLabel: f.label?.trim().slice(0, 80) || 'the business', identifiers: [], forbidden: [], preferredOutcome: null });
      await sb.submit(brief, 'operator');
      return reply.redirect('/console', 303);
    });
  });

  app.setErrorHandler((err, req, reply) => {
    log.error({ err, path: req.url.split('?')[0] }, 'request failed');
    const code = (err as any).statusCode ?? 500;
    if (req.method === 'GET' && req.headers.accept?.includes('text/html')) return html(reply.code(code), pages.message(cfg, 'Something went wrong', 'This is a fault here, not something you did. Try again in a moment.'));
    return reply.code(code).send('Something went wrong. Try again in a moment.');
  });
  app.setNotFoundHandler((_req, reply) => html(reply.code(404), pages.message(cfg, 'Page not found', 'Check the address, or start again from the front page.')));
  // Code 1012 tells Conversation Relay to keep the call up and reconnect to whatever starts next.
  app.addHook('preClose', async () => { for (const ws of wss.clients) ws.close(1012); });
  return { app, sb, repo };
}
