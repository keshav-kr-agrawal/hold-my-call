import type { Config } from '../config.js';
import { h, page, Html } from './html.js';
import { showPhone, maskPhone } from '../domain/phone.js';
import { OUTCOME_TEXT, isOver } from '../domain/state.js';
import { clockTime, minutes, sentence, toYou } from '../domain/words.js';
import { dollars } from '../domain/money.js';
import type { Brief, Errand, Leg, Speaker } from '../domain/types.js';

const HEARD: Record<Speaker, string> = { line: 'Them', agent: 'Assistant', user: 'You', event: '' };
export const STATUS_TEXT: Record<Errand['status'], string> = {
  queued: 'Getting ready', dialing: 'Dialling', in_menu: 'Working the menu', on_hold: 'On hold', human_detected: 'A person answered',
  bridging: 'Ringing you', connected: 'You are talking', completed: 'Finished', failed: 'Did not get through', abandoned: 'Stopped',
};

export function landing(cfg: Config, o: { notice?: string } = {}): string {
  const number = showPhone(cfg.MAIN_NUMBER);
  const practice = !!cfg.MOCK_NUMBER;
  return page('Hold My Call', h`<div class="wrap">
<header>Hold My Call</header>
<main>
<section class="hero">
<h1>Hang up. I’ll hold.</h1>
<p>Call this number and say who you need to reach. I dial them, work the menu, and wait through the music. When a person picks up, your phone rings and they are on the line.</p>
<a class="dial" href="tel:${cfg.MAIN_NUMBER}">${number}</a>
</section>
<section class="band">
<h2>A 15 minute call, and how much of it is yours</h2>
<dl class="lanes">
<dt>You</dt><dd class="lane" aria-label="You talk for 40 seconds at the start and again when a person answers"><span class="talk" style="flex:4"></span><span class="free" style="flex:74">Your day</span><span class="talk" style="flex:22">You talk</span></dd>
<dt>Hold My Call</dt><dd class="lane" aria-label="The assistant takes the brief, works the menu, holds, then leaves"><span class="talk" style="flex:4"></span><span class="menu" style="flex:9">Menu</span><span class="hold" style="flex:65"></span><span class="free" style="flex:22"></span></dd>
</dl>
<div class="key"><span><i style="background:var(--ink)"></i>Talking</span><span><i style="background:var(--menu)"></i>Pressing keys</span><span><i style="background:var(--hold)"></i>Hold music</span></div>
</section>
<section class="band split">
<div><h2>Say it in one breath</h2>
<p class="breath">“Cancel my broadband, ask about the retention offer, don’t accept anything, and call ${practice ? 'the practice line' : '415 555 0100'}.”</p>
${practice ? h`<p class="muted" style="margin-top:1rem">The practice line is Northwind Broadband, a business that does not exist. It has a real menu, about a minute of hold music, and someone at the end.</p>` : ''}</div>
<div><h2>What I will not do</h2>
<ul class="plain"><li>Pretend to be you. I say I am an automated assistant every time.</li><li>Accept an offer, agree to a fee, or make a payment.</li><li>Give a password, one-time code, card number or date of birth. When they ask, I hand the call to you.</li><li>Call emergency, crisis or government identity lines.</li></ul></div>
</section>
<section class="band" id="report"><h2>Read your report</h2>
${o.notice ? h`<p class="notice" role="alert">${o.notice}</p>` : ''}
<form class="lookup" method="post" action="/lookup">
<label>Report code<input name="code" inputmode="numeric" autocomplete="off" pattern="[0-9 ]{6,11}" required placeholder="482913"></label>
<label>Last 4 of your phone<input name="last4" inputmode="numeric" autocomplete="off" pattern="[0-9]{4}" required placeholder="0142"></label>
<button>Open report</button></form>
<p class="muted" style="margin-top:.75rem">You hear the code at the end of your call.</p></section>
</main>
<footer>Calls to businesses are recorded for the person who asked, after everyone on the line has been told. Recordings are deleted after ${cfg.RETENTION_DAYS} days.</footer>
</div>`, { cls: 'home' });
}

export interface ReportData {
  errand: Errand; brief: Brief; phone: string; report: any | null; legs: Leg[];
  lines: { at: Date; speaker: Speaker; text: string }[];
  menus: any[]; holds: { kind: string; started_at: Date; ended_at: Date | null }[]; handoff: any | null;
  zone: string;
}

function lanes(d: ReportData): Html | string {
  const { errand: e } = d;
  if (!e.startedAt || !e.endedAt) return '';
  const start = new Date(e.startedAt).getTime(); const end = new Date(e.endedAt).getTime();
  const firstHold = d.holds[0] ? new Date(d.holds[0].started_at).getTime() : null;
  const human = d.handoff ? new Date(d.handoff.detected_at).getTime() : null;
  const bridge = d.handoff?.bridge_started_at ? new Date(d.handoff.bridge_started_at).getTime() : null;
  const seg = (cls: string, ms: number, text = '') => (ms > 0 ? h`<span class="${cls}" style="flex:${Math.max(1, Math.round(ms / 1000))}">${text}</span>` : '');
  const menuEnd = firstHold ?? human ?? end;
  const holdEnd = human ?? end;
  return h`<section><h2>Whose time it took</h2><dl class="lanes">
<dt>You</dt><dd class="lane">${bridge ? [seg('free', bridge - start, 'Free'), seg('talk', end - bridge, minutes((end - bridge) / 1000))] : seg('free', end - start, 'Free')}</dd>
<dt>Assistant</dt><dd class="lane">${seg('menu', menuEnd - start)}${seg('hold', holdEnd - menuEnd)}${human ? seg('talk', (bridge ?? end) - human) : ''}${bridge ? seg('free', end - bridge) : ''}</dd></dl>
<div class="key"><span><i style="background:var(--menu)"></i>Menu, ${minutes((menuEnd - start) / 1000)}</span>${holdEnd > menuEnd ? h`<span><i style="background:var(--hold)"></i>Hold, ${minutes((holdEnd - menuEnd) / 1000)}</span>` : ''}<span><i style="background:var(--ink)"></i>Talking</span></div></section>`;
}

export function report(d: ReportData, cfg: Config, notice?: string): string {
  const { errand: e, brief: b } = d;
  const over = isOver(e.status);
  const began = new Date(e.startedAt ?? e.createdAt);
  const when = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: d.zone, ...o }).format(began);
  const since = (at: Date | string) => clockTime(Math.max(0, (new Date(at).getTime() - began.getTime()) / 1000));
  const hold = d.report?.hold_seconds ?? 0;
  const box = (yes: boolean, text: string) => h`<li class="${yes ? 'yes' : 'no'}"><b aria-hidden="true">${yes ? 'x' : ''}</b><span>${text}${yes ? '' : h`<span hidden>: no</span>`}</span></li>`;
  const recording = d.legs.find((l) => l.recordingUrl)?.recordingUrl;
  const title = over ? 'While you were out' : 'Holding for you';
  return page(`${over ? OUTCOME_TEXT[e.outcome!] : STATUS_TEXT[e.status]}: ${b.targetLabel}`, h`<div class="wrap">
<header><a href="/">Hold My Call</a></header>
${notice ? h`<p class="notice" role="status">${notice}</p>` : ''}
<main>
<article class="slip">
<div class="slip-top"><h1>${title}</h1></div>
<dl class="fields">
<div class="field"><dt>For</dt><dd>${maskPhone(d.phone)}</dd></div>
<div class="field"><dt>Date and time</dt><dd>${when({ month: 'short', day: 'numeric' })}, ${when({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}</dd></div>
<div class="field"><dt>Called</dt><dd>${b.targetLabel === 'the business' ? showPhone(b.target) : b.targetLabel}</dd></div>
<div class="field"><dt>Phone</dt><dd>${showPhone(b.target)}</dd></div>
<div class="field wide"><dt>You asked me to</dt><dd>${sentence(toYou(b.need))}${b.preferredOutcome ? ` ${sentence(`Ask about ${toYou(b.preferredOutcome)}`)}` : ''}</dd></div>
${b.forbidden.length ? h`<div class="field wide"><dt>And not to</dt><dd>${b.forbidden.map((f) => sentence(toYou(f))).join(' ')}</dd></div>` : ''}
</dl>
<ul class="boxes">
${box(d.menus.length > 0, 'Worked the menu')}${box(hold >= 5, hold >= 5 ? `Waited on hold ${clockTime(hold)}` : 'Waited on hold')}
${box(d.handoff?.first_words && e.runtime.handoffReason === 'human', 'A person answered')}${box(!!d.handoff?.bridge_started_at, 'You were connected')}
${box(e.outcome === 'authentication_required', 'Needs your details')}${box(over && e.status !== 'completed', 'Try again')}
</ul>
<div class="message"><h2>Message</h2>
<p>${over ? d.report?.summary ?? OUTCOME_TEXT[e.outcome!] : h`<span class="live-dot"></span>${STATUS_TEXT[e.status]}${e.status === 'on_hold' && e.runtime.holdStartedAt ? `, ${minutes((Date.now() - new Date(e.runtime.holdStartedAt).getTime()) / 1000)} so far` : ''}.`}</p>
${e.reference ? h`<div class="ref"><span>Reference number</span><strong>${e.reference}</strong></div>` : ''}
${d.handoff?.callback_number_taken ? h`<div class="ref"><span>Call them back on</span><strong>${showPhone(d.handoff.callback_number_taken)}</strong></div>` : ''}
</div></article>

${over ? h`<section class="actions">
<form method="post" action="/r/${e.token}/again"><button>Call them again</button></form>
<form method="post" action="/r/${e.token}/remind"><button class="quiet">Remind me tomorrow</button></form>
${recording && !e.disputedAt ? h`<form method="post" action="/r/${e.token}/keep"><button class="quiet">Keep this recording</button></form>` : ''}</section>`
    : h`<section class="actions"><form method="post" action="/r/${e.token}/stop"><button class="stop">Stop this call</button></form></section>`}

${recording ? h`<section><h2>Recording</h2><audio controls preload="none" src="${recording}"></audio><p class="muted">${e.disputedAt ? 'Kept until you tell us otherwise.' : `Deleted after ${cfg.RETENTION_DAYS} days unless you keep it.`} Starts after they were told the call is recorded.</p></section>` : ''}
${lanes(d)}
${d.menus.length ? h`<section><h2>Keys I pressed</h2><ol class="path">${d.menus.map((m) => h`<li><time>${since(m.captured_at)}</time><span><b>${m.chosen_digit}</b> for ${m.chosen_label}${m.chosen_by === 'learned' ? h` <span class="muted">(remembered from last time)</span>` : m.confidence < 0.5 ? h` <span class="muted">(a guess)</span>` : ''}</span></li>`)}</ol></section>` : ''}
${d.lines.length ? h`<section><h2>What was said</h2><div class="lines">${feed(d.lines, since)}</div>
<p style="margin-top:1rem"><a href="/r/${e.token}/transcript.txt">Download as text</a></p></section>` : ''}
</main></div>`, { cls: 'report', ...(over ? (d.report && Date.now() - new Date(e.endedAt!).getTime() < 60_000 ? { refresh: 10 } : {}) : { refresh: 4 }) });
}

const feed = (lines: ReportData['lines'], since: (d: Date) => string): Html[] =>
  lines.map((l) => (l.speaker === 'event' ? h`<div class="event"><time>${since(l.at)}</time><p>${l.text}</p></div>` : h`<div class="${l.speaker}"><time>${since(l.at)}</time><b>${HEARD[l.speaker]}</b><p>${l.text}</p></div>`));

export function transcriptText(d: ReportData): string {
  const began = new Date(d.errand.startedAt ?? d.errand.createdAt).getTime();
  return [`Hold My Call: ${d.brief.targetLabel}, ${showPhone(d.brief.target)}`, `Started ${new Date(began).toISOString()}`, d.errand.reference ? `Reference ${d.errand.reference}` : '', '',
    ...d.lines.map((l) => `${clockTime((new Date(l.at).getTime() - began) / 1000).padStart(6)}  ${(HEARD[l.speaker] || '*').padEnd(10)} ${l.text}`)].join('\n') + '\n';
}

export interface ConsoleData {
  live: { id: string; token: string; status: Errand['status']; label: string; number: string; user: string; need: string; seconds: number; holdSeconds: number; attempts: number; spend: number; lines: { speaker: Speaker; text: string }[] }[];
  spentToday: number; cap: number;
  latency: { name: string; target: number; median: number | null; p95: number | null; n: number }[];
}

export function liveCalls(d: ConsoleData): string {
  return h`<div class="calls">${d.live.map((c) => h`<article class="call">
<div class="call-top"><div><strong>${c.label}</strong>${STATUS_TEXT[c.status]}${c.attempts > 1 ? `, attempt ${c.attempts}` : ''}</div><span class="timer">${clockTime(c.status === 'on_hold' ? c.holdSeconds : c.seconds)}</span></div>
<div class="feed" data-id="${c.id}"><div class="lines">${feed(c.lines as any, () => '')}</div></div>
<div class="call-foot"><span class="muted">${c.user}. ${sentence(c.need)} ${dollars(c.spend)} so far.</span><form method="post" action="/console/kill/${c.id}"><button class="stop">End call</button></form></div></article>`)}</div>
${d.live.length ? '' : h`<p class="empty">No calls right now. When someone hands off a call, it appears here with the menu and the hold as they happen.</p>`}`.s;
}

export function consolePage(d: ConsoleData, o: { recent: { e: Errand; b: Brief }[]; failures: any[]; blocks: any[]; cfg: Config; notice?: string }): string {
  const ms = (v: number | null) => (v === null ? '' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
  return page('Console: Hold My Call', h`<div class="wrap">
<header><h1>Hold My Call console</h1><span class="stat"><b id="n">${d.live.length}</b>live</span><span class="stat"><b id="spent">${dollars(d.spentToday)}</b>of ${dollars(d.cap)} spent in 24 hours</span></header>
${o.notice ? h`<p class="notice" role="status" style="margin-top:1rem">${o.notice}</p>` : ''}
<main>
<h2>Live calls</h2><div id="live">${new Html(liveCalls(d))}</div>
<h2>Businesses that keep failing</h2>
${o.failures.length ? h`<div class="scroll"><table><tr><th>Business</th><th>Number</th><th>What went wrong</th><th class="num">Times</th></tr>${o.failures.map((f) => h`<tr><td>${f.label}</td><td class="typed">${showPhone(f.number)}</td><td class="long">${OUTCOME_TEXT[f.outcome as keyof typeof OUTCOME_TEXT] ?? f.outcome}</td><td class="num">${f.count}</td></tr>`)}</table></div>` : h`<p class="empty">No failures recorded.</p>`}
<h2>Response times</h2>
<div class="scroll"><table><tr><th>Step</th><th class="num">Target</th><th class="num">Median</th><th class="num">95th percentile</th><th class="num">Calls</th></tr>${d.latency.map((l) => h`<tr><td>${l.name}</td><td class="num">${ms(l.target)}</td><td class="num">${ms(l.median)}</td><td class="num">${ms(l.p95)}</td><td class="num">${l.n}</td></tr>`)}</table></div>
<h2>Recent errands</h2>
${o.recent.length ? h`<div class="scroll"><table><tr><th>Started</th><th>Business</th><th>Errand</th><th>Result</th><th>Reference</th><th class="num">Cost</th><th></th></tr>${o.recent.map(({ e, b }) => h`<tr><td>${new Date(e.createdAt).toISOString().slice(5, 16).replace('T', ' ')}</td><td>${b.targetLabel}</td><td class="long">${sentence(b.need)}</td><td>${e.outcome ? OUTCOME_TEXT[e.outcome] : STATUS_TEXT[e.status]}</td><td class="typed">${e.reference}</td><td class="num">${dollars(e.spendCents)}</td><td><a href="/r/${e.token}">Report</a></td></tr>`)}</table></div>` : h`<p class="empty">Nothing yet. Place a test errand below.</p>`}
<h2>Place a test errand</h2>
<form class="row" method="post" action="/console/errand">
<label>Ring this phone<input name="phone" required placeholder="+14155550142"></label>
<label>Call this business<input name="target" required value="${o.cfg.MOCK_NUMBER ?? ''}" placeholder="+14155550100"></label>
<label>Business name<input name="label" value="${o.cfg.MOCK_NUMBER ? 'Northwind Broadband' : ''}"></label>
<label>What to ask for<input name="need" required value="cancel my broadband"></label><button>Start</button></form>
<p class="muted" style="margin-top:.6rem">Only use a phone whose owner has agreed. The same limits apply as for a caller.</p>
<h2>Blocked numbers</h2>
${o.blocks.length ? h`<div class="scroll"><table>${o.blocks.map((b) => h`<tr><td class="typed">${showPhone(b.number_e164)}</td><td class="long">${b.reason}</td><td><form method="post" action="/console/unblock"><input type="hidden" name="number" value="${b.number_e164}"><button class="quiet">Unblock</button></form></td></tr>`)}</table></div>` : ''}
<form class="row" method="post" action="/console/block" style="margin-top:.8rem"><label>Number<input name="number" required placeholder="+14155550100"></label><label>Reason<input name="reason" required></label><button>Block number</button></form>
</main></div><script src="/assets/console.js"></script>`, { cls: 'console' });
}
