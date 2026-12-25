import type { Config } from '../../config.js';
import type { Errand, Speaker } from '../../domain/types.js';
import { showPhone } from '../../domain/phone.js';
import { OUTCOME_TEXT } from '../../domain/state.js';
import type { Outcome } from '../../domain/types.js';
import { clockTime, sentence } from '../../domain/words.js';
import { dollars } from '../../domain/money.js';
import { Html, h, page, type Part } from '../html.js';
import { STATUS_TEXT, feed, mark } from './shared.js';

export interface Live {
  id: string; token: string; status: Errand['status']; label: string; number: string; user: string; need: string;
  seconds: number; holdSeconds: number; attempts: number; spend: number; lines: { speaker: Speaker; text: string }[];
}
export interface Frame { live: number; spent: number; cap: number; notice?: string }
/** The same endings, told to the operator instead of the caller. */
const ENDED: Record<Outcome, string> = {
  ...OUTCOME_TEXT, connected: 'Caller spoke to a person', authentication_required: 'Needed something only the caller knows',
  not_heard: 'Joined, but the caller was not heard', user_unavailable: 'A person answered, the caller did not', error: 'Something went wrong here',
};
const NOW = { ...STATUS_TEXT, bridging: 'Ringing the caller', connected: 'Caller is talking' };
const TABS = [['', 'Live'], ['/calls', 'Calls'], ['/numbers', 'Numbers'], ['/speed', 'Speed'], ['/setup', 'Setup']] as const;
type Tab = (typeof TABS)[number][0];

const shell = (tab: Tab, f: Frame, body: Part): string => {
  const name = TABS.find(([t]) => t === tab)![1];
  const share = Math.min(100, (f.spent / Math.max(1, f.cap)) * 100);
  return page(`${name}: Hold My Call console`, h`<div class="desk"><header class="rail"><a class="brand" href="/console">${mark}Hold My Call</a>
<nav aria-label="Console">${TABS.map(([t, n]) => h`<a href="/console${t}"${t === tab ? h` aria-current="page"` : ''}>${n}${t === '' ? h`<b id="n"${f.live ? '' : h` hidden`}>${f.live}</b>` : ''}</a>`)}</nav>
<div class="spend"><p><b id="spent">${dollars(f.spent)}</b> of ${dollars(f.cap)}</p><div class="meter" role="meter" aria-label="Spent in the last 24 hours" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(share)}"><i id="meter" style="width:${share.toFixed(1)}%"></i></div><p>Last 24 hours</p></div></header>
<main id="main"><h1>${name}</h1>${f.notice ? h`<p class="notice" role="status">${f.notice}</p>` : ''}${body}</main></div>`, { cls: 'console' });
};
const none = (text: string) => h`<p class="empty">${text}</p>`;
/** On a phone each row becomes a card, so every cell carries the name of its column. */
const table = (head: Html[], rows: Html[]) => {
  const names = head.map((x) => x.s.replace(/<[^>]*>/g, ''));
  return h`<div class="scroll"><table><thead><tr>${head}</tr></thead><tbody>${rows.map((r) => { let i = 0; return new Html(r.s.replace(/<td/g, () => `<td data-name="${names[i++] ?? ''}"`)); })}</tbody></table></div>`;
};
const th = (t: string, num = false) => h`<th${num ? h` class="num"` : ''}>${t}</th>`;
const stamp = (d: Date | string) => new Date(d).toISOString().slice(0, 16).replace('T', ' ');

export function liveCalls(live: Live[]): string {
  return (live.length ? h`<div class="calls">${live.map((c) => h`<article class="call"><div class="call-top"><div><h2>${c.label}</h2><p><span class="live-dot"></span>${NOW[c.status]}${c.attempts > 1 ? `, attempt ${c.attempts}` : ''}</p></div><span class="timer typed">${clockTime(c.status === 'on_hold' ? c.holdSeconds : c.seconds)}</span></div>
<div class="feed" data-id="${c.id}" tabindex="0" aria-label="Transcript of the call to ${c.label}"><div class="lines">${feed(c.lines)}</div></div>
<div class="call-foot"><p>${sentence(c.need)}<br><span class="muted">${c.user}, ${dollars(c.spend)} so far</span></p><form method="post" action="/console/kill/${c.id}"><button class="stop">End call</button></form></div></article>`)}</div>`
    : none('No calls right now. When someone hands one over, its menu and hold appear here as they happen.')).s;
}

export function livePage(f: Frame, live: Live[], cfg: Config): string {
  return shell('', f, h`<div id="live" data-console="/console/live">${new Html(liveCalls(live))}</div>
<section><h2>Place a test call</h2><form class="row" method="post" action="/console/errand">
<label>Ring this phone<input class="typed" name="phone" type="tel" required placeholder="+14155550142"></label>
<label>Call this business<input class="typed" name="target" type="tel" required value="${cfg.MOCK_NUMBER ?? ''}" placeholder="+14155550100"></label>
<label>Its name<input name="label" value="${cfg.MOCK_NUMBER ? 'Northwind Broadband' : ''}"></label>
<label>What to ask for<input name="need" required value="cancel my broadband"></label><button>Place call</button></form>
<p class="muted">Only ring a phone whose owner has agreed. The usual limits apply.</p></section>`);
}

export function callsPage(f: Frame, o: { rows: any[]; q: string; show: string; page: number; more: boolean }): string {
  const link = (p: Record<string, string | number>) => `/console/calls?${new URLSearchParams({ q: o.q, show: o.show, page: '1', ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v)])) })}`;
  return shell('/calls', f, h`<div class="tools"><form method="get" action="/console/calls" role="search"><input type="hidden" name="show" value="${o.show}"><label class="sr" for="q">Search calls</label><input id="q" name="q" type="search" value="${o.q}" placeholder="Business, number or reference"><button class="quiet">Search</button></form>
<nav class="tabs" aria-label="Filter">${[['all', 'All'], ['connected', 'Got through'], ['missed', 'Did not']].map(([k, n]) => h`<a href="${link({ show: k! })}"${k === o.show ? h` aria-current="true"` : ''}>${n}</a>`)}</nav></div>
${o.rows.length ? table([th('Started (UTC)'), th('Business'), th('Request'), th('Result'), th('Reference'), th('Hold', true), th('Cost', true), th('')],
    o.rows.map((r) => h`<tr><td>${stamp(r.created_at)}</td><td>${r.label}<br><span class="muted">${showPhone(r.number)}</span></td><td class="long">${r.need ? sentence(r.need) : h`<span class="muted">Deleted by the caller</span>`}</td><td class="mid">${r.outcome ? ENDED[r.outcome as Outcome] : h`<span class="live-dot"></span>${NOW[r.status as Errand['status']]}`}</td><td class="typed">${r.reference}</td><td class="num">${r.hold ? clockTime(r.hold) : ''}</td><td class="num">${dollars(r.cents)}</td><td>${r.need ? h`<a href="/r/${r.token}">Report</a>` : ''}</td></tr>`))
    : none(o.q || o.show !== 'all' ? 'No calls match. Clear the search or choose All.' : 'No calls yet. Place a test call from the Live page.')}
${o.page > 1 || o.more ? h`<nav class="pages" aria-label="Pages">${o.page > 1 ? h`<a href="${link({ page: o.page - 1 })}">Newer</a>` : ''}${o.more ? h`<a href="${link({ page: o.page + 1 })}">Older</a>` : ''}</nav>` : ''}`);
}

export function numbersPage(f: Frame, o: { failures: any[]; kept: { number: string; label: string; kept: number; broken: number; waiting: number }[]; blocks: any[] }): string {
  return shell('/numbers', f, h`<section><h2>Where calls keep failing</h2><p class="muted">The same number failing often is a menu to fix, not many separate problems.</p>
${o.failures.length ? table([th('Business'), th('Number'), th('What went wrong'), th('Times', true)], o.failures.map((x) => h`<tr><td>${x.label}</td><td class="typed">${showPhone(x.number)}</td><td class="long">${ENDED[x.outcome as Outcome] ?? x.outcome}</td><td class="num">${x.count}</td></tr>`)) : none('No failed calls.')}</section>
<section><h2>Who keeps their word</h2><p class="muted">What each business said it would do for a caller, and whether the caller says it happened.</p>
${o.kept.length ? table([th('Business'), th('Number'), th('Kept', true), th('Not kept', true), th('Waiting', true)], o.kept.map((x) => h`<tr><td>${x.label}</td><td class="typed">${showPhone(x.number)}</td><td class="num">${x.kept}</td><td class="num">${x.broken}</td><td class="num">${x.waiting}</td></tr>`)) : none('No promises yet. They are picked out of the conversation after a person answers.')}</section>
<section><h2>Never call</h2><p class="muted">A business that refuses assistants is added here by itself. Emergency, crisis and government identity lines are always blocked.</p>
${o.blocks.length ? table([th('Number'), th('Why'), th('')], o.blocks.map((b) => h`<tr><td class="typed">${showPhone(b.number_e164)}</td><td class="long">${b.reason}</td><td class="num"><form method="post" action="/console/unblock"><input type="hidden" name="number" value="${b.number_e164}"><button class="link">Unblock</button></form></td></tr>`)) : ''}
<form class="row" method="post" action="/console/block"><label>Number<input class="typed" name="number" type="tel" required placeholder="+14155550100"></label><label>Why<input name="reason" required maxlength="200"></label><button>Block number</button></form></section>`);
}

export interface Speed { name: string; target: number; median: number | null; p95: number | null; n: number }
export function speedPage(f: Frame, o: { speed: Speed[]; outcomes: { outcome: Outcome; count: number }[] }): string {
  const time = (v: number | null) => (v === null ? '' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
  // Judged at the precision shown, so 25.0 s never misses a 25.0 s target.
  const over = (v: number, target: number) => Math.round((v - target) / 100);
  const total = o.outcomes.reduce((s, x) => s + x.count, 0);
  return shell('/speed', f, h`<section><h2>Response times</h2><p class="muted">Last 200 calls. A person who answers waits only a few seconds.</p>
${table([th('Step'), th('Target', true), th('Median', true), th('95th percentile', true), th('Calls', true), th('')], o.speed.map((l) => h`<tr><td>${l.name}</td><td class="num">${time(l.target)}</td><td class="num">${time(l.median)}</td><td class="num">${time(l.p95)}</td><td class="num">${l.n}</td><td>${l.p95 === null ? h`<span class="muted">No data</span>` : over(l.p95, l.target) <= 0 ? 'On target' : over(l.median!, l.target) <= 0 ? h`<span class="warn">Slow at times</span>` : h`<span class="warn">Too slow</span>`}</td></tr>`))}</section>
<section><h2>How calls end</h2><p class="muted">Last 30 days.</p>
${total ? table([th('Result'), th('Calls', true), th('Share', true)], o.outcomes.map((x) => h`<tr><td>${ENDED[x.outcome]}</td><td class="num">${x.count}</td><td class="num">${Math.round((x.count / total) * 100)}%</td></tr>`)) : none('No finished calls yet.')}</section>`);
}

export function setupPage(f: Frame, cfg: Config): string {
  const row = (good: boolean, name: string, value: string, fix = '') => h`<tr><td>${name}</td><td class="long">${value}${good ? '' : h`<br><span class="muted">${fix}</span>`}</td><td>${good ? 'Ready' : h`<span class="warn">To do</span>`}</td></tr>`;
  const info = (name: string, value: string) => h`<tr><td>${name}</td><td class="long">${value}</td></tr>`;
  const real = /^https:/.test(cfg.PUBLIC_URL);
  return shell('/setup', f, h`<section><h2>Before the public uses it</h2><div class="facts">${table([th('What'), th('Now'), th('')], [
    row(real, 'Public address', cfg.PUBLIC_URL, 'Set PUBLIC_URL to an https address.'),
    row(!!cfg.DATABASE_URL, 'Database', cfg.DATABASE_URL ? 'Postgres' : 'Embedded, stored on this machine', 'Set DATABASE_URL, or make sure DATA_DIR is on a disk that survives a deploy.'),
    row(!!cfg.ANTHROPIC_API_KEY, 'Language model', cfg.ANTHROPIC_API_KEY ? 'On' : 'Off, running on rules alone', 'Set ANTHROPIC_API_KEY for better summaries and unusual menus.'),
    row(!!cfg.MOCK_NUMBER, 'Practice line', cfg.MOCK_NUMBER ? showPhone(cfg.MOCK_NUMBER) : 'None', 'Set MOCK_NUMBER so people can try it safely.'),
    row(!!cfg.OPERATOR_NAME && !!cfg.CONTACT_EMAIL, 'Privacy and terms', cfg.OPERATOR_NAME && cfg.CONTACT_EMAIL ? `${cfg.OPERATOR_NAME}, ${cfg.CONTACT_EMAIL}` : 'No name or contact address', 'Set OPERATOR_NAME and CONTACT_EMAIL, and have the wording checked for where you operate.'),
  ])}</div><p class="muted">This page reads the configuration. It does not test the phone numbers: run <code>npm run setup:twilio</code> for that.</p></section>
<section><h2>Rules in force</h2><div class="facts">${table([th('Rule'), th('Setting')], [
    info('Who can be called', cfg.OPEN_DIALING ? 'Any business that is not blocked' : `The practice line${cfg.ALLOWED_TARGETS.length ? ` and ${cfg.ALLOWED_TARGETS.length} allowed ${cfg.ALLOWED_TARGETS.length === 1 ? 'number' : 'numbers'}` : ' only'}`),
    info('Calling hours', `${cfg.CALL_WINDOW_START}:00 to ${cfg.CALL_WINDOW_END}:00 where the business is`),
    info('Longest hold', `${cfg.MAX_HOLD_MINUTES} minutes`), info('Attempts for each request', String(cfg.MAX_ATTEMPTS)),
    info('Calls at once', `${cfg.MAX_CONCURRENT_CALLS} in total, 1 for each phone`), info('Daily spending limit', `${dollars(cfg.GLOBAL_DAILY_CAP_CENTS)} in total, ${dollars(cfg.USER_DAILY_CAP_CENTS)} for each phone`),
    info('Recording', cfg.RECORDING ? `On, after disclosure${cfg.RECORDING_OFF_PREFIXES.length ? `, except numbers starting ${cfg.RECORDING_OFF_PREFIXES.join(', ')}` : ''}` : 'Off'), info('Kept for', `${cfg.RETENTION_DAYS} days`), info('Text messages', cfg.SMS ? 'On' : 'Off'), info('Ring callers when a promise is due', cfg.CHECK_BACK ? 'On, twice at most' : 'Off'),
  ])}</div><p class="muted">Change these with environment variables, then restart.</p></section>`);
}
