import type { Config } from '../../config.js';
import type { Brief, Errand, Leg, Promised, Speaker } from '../../domain/types.js';
import { UNNAMED } from '../../domain/types.js';
import { maskPhone, showPhone } from '../../domain/phone.js';
import { OUTCOME_TEXT, isOver } from '../../domain/state.js';
import { sayDay } from '../../domain/days.js';
import { clockTime, minutes, sentence, speechMs, toYou } from '../../domain/words.js';
import { Html, h, page, type Part } from '../html.js';
import { HEARD, STATUS_TEXT, feed, foot, top } from './shared.js';

export interface ReportData {
  errand: Errand; brief: Brief; phone: string; report: any | null; legs: Leg[];
  lines: { at: Date; speaker: Speaker; text: string }[];
  menus: any[]; holds: { kind: string; started_at: Date; ended_at: Date | null }[]; handoff: any | null;
  zone: string; now: number;
  /** What they said on this call, and on the ones before it about the same thing. */
  promises: Promised[]; soon: boolean; trail: { p: Promised; token: string }[]; chases: Record<string, string>;
  /** Promises already put to somebody. */
  quoted: Set<string>;
  /** The promise your phone is ringing about at this moment. */
  ringing?: string;
  /** The link to hand out. `shared` is set on the page it opens, which can be read but not used. */
  shareUrl: string; shared?: string;
}
const ms = (d: Date | string) => new Date(d).getTime();

function lanes(d: ReportData): Html | string {
  const { errand: e } = d;
  if (!e.startedAt || !e.endedAt) return '';
  const start = ms(e.startedAt); const end = ms(e.endedAt);
  const firstHold = d.holds[0] ? ms(d.holds[0].started_at) : null;
  const human = d.handoff ? ms(d.handoff.detected_at) : null;
  const bridge = d.handoff?.bridge_started_at ? ms(d.handoff.bridge_started_at) : null;
  const seg = (cls: string, len: number, text = '') => (len > 0 ? h`<span class="${cls}" style="flex:${Math.max(1, Math.round(len / 1000))}">${text}</span>` : '');
  const menuEnd = firstHold ?? human ?? end;
  const holdEnd = human ?? end;
  // The slip and this chart say the same number.
  const held = d.report?.hold_seconds ?? (holdEnd - menuEnd) / 1000;
  return h`<section><h2>How the time went</h2><dl class="lanes">
<dt>You</dt><dd class="lane">${bridge ? [seg('free', bridge - start, 'Free'), seg('talk', end - bridge, 'Talking')] : seg('free', end - start, 'Free')}</dd>
<dt>Assistant</dt><dd class="lane">${seg('menu', menuEnd - start)}${seg('hold', holdEnd - menuEnd)}${human ? seg('talk', (bridge ?? end) - human) : ''}${bridge ? seg('free', end - bridge) : ''}</dd></dl>
<ul class="key"><li><i class="menu"></i>Menu, ${minutes((menuEnd - start) / 1000)}</li>${holdEnd > menuEnd ? h`<li><i class="hold"></i>Hold, ${minutes(held)}</li>` : ''}${human ? h`<li><i class="talk"></i>With a person, ${minutes((end - human) / 1000)}</li>` : ''}</ul></section>`;
}

const STAMP: Partial<Record<Promised['status'], string>> = { kept: 'Kept', broken: 'Not kept' };

/** Their words, the name and the date, and whether it came true. */
function promised(d: ReportData, cfg: Config): Html | string {
  if (!d.promises.length && !d.trail.length) return '';
  const { errand: e, zone } = d;
  const at = (p: Promised, what: string) => `/r/${e.token}/promise/${p.id}/${what}`;
  const press = (p: Promised, what: string, text: string, cls = 'quiet') => h`<form method="post" action="${at(p, what)}"><button class="${cls}">${text}</button></form>`;
  const practice = d.brief.target === cfg.MOCK_NUMBER;
  const rec = d.legs.find((l) => l.recordingUrl && l.recordingStartedAt);
  // The transcript line lands when they stop speaking, so start a breath before the sentence began.
  const moment = (p: Promised) => (rec ? Math.max(0, (ms(p.saidAt) - speechMs(p.quote) - ms(rec.recordingStartedAt!)) / 1000 - 1.5) : null);
  const ahead = (p: Promised) => p.dated && ms(p.dueAt) > d.now;
  const state = (p: Promised) => (d.ringing === p.id ? h`<span class="live-dot"></span>I am ringing you about this now. Pick up and tell me if it happened.`
    : practice && d.soon && p.askAt && !p.asks ? 'This is the practice line, so let’s pretend that day has come. Your phone rings in a minute.'
      : practice ? 'This is the practice line, so you need not wait for the day.'
        : p.asks ? (p.askAt ? `I rang you about this. I will try once more on ${sayDay(p.askAt, zone)}.` : 'I rang you about this and could not reach you. Did it happen?')
          : p.askAt ? `I will ring you ${p.dated ? 'after that' : `on ${sayDay(p.askAt, zone)}`} and ask if it happened.` : ahead(p) ? 'Tell me here when it has happened.' : 'Did it happen?');
  const entry = (p: Promised, body: Part, link: Part = '') => h`<li><q>${p.quote.replace(/\.$/, '')}</q><p class="by">${p.who ? `${p.who}, ` : ''}${sayDay(p.saidAt, zone)}. ${p.dated ? `Due by ${sayDay(p.dueAt, zone)}.` : 'They gave no date.'}${link}</p>${STAMP[p.status] ? h`<strong class="stamped">${STAMP[p.status]}</strong>${p.status === 'broken' && practice && ahead(p) ? h`<p class="next">On the practice line I pretend that day has already passed.</p>` : ''}` : ''}${body}</li>`;
  return h`<div class="promised"><h2>${d.trail.length ? 'What they have promised so far' : 'What they promised'}</h2><ol>
${d.trail.map(({ p, token }) => entry(p, '', token && !d.shared ? h` <a href="/r/${token}">See that call</a>` : ''))}
${d.promises.map((p) => {
    const from = moment(p);
    return entry(p, isOver(e.status) && !d.shared ? h`${p.status === 'waiting' ? h`<p class="next">${state(p)}</p>${d.ringing === p.id ? '' : h`<div class="actions">${press(p, 'kept', 'It happened')}${ahead(p) && !practice ? '' : press(p, 'broken', 'It did not')}</div>${p.askAt ? press(p, 'dropped', 'Do not ring me about this', 'link') : ''}${practice && !(d.soon && p.askAt && !p.asks) ? press(p, 'ask', 'Ring me now, as if it were due', 'link') : ''}`}`
      : p.status === 'broken' ? (d.quoted.has(p.id) ? (d.chases[p.chasedBy!] ? h`<p class="next"><a href="/r/${d.chases[p.chasedBy!]}">See the call where I quoted this</a></p>` : '') : h`${p.chasedBy ? h`<p class="next">I called them back, but could not put you through.</p>` : ''}<a class="button" href="${at(p, 'chase')}">Call them and quote this</a>${p.chasedBy ? '' : press(p, 'waiting', 'Change this answer', 'link')}`)
      : h`${p.status === 'dropped' ? h`<p class="next">I will not ring you about this.</p>` : ''}${press(p, 'waiting', 'Change this answer', 'link')}`}` : '',
    from !== null ? h` <button type="button" class="link" data-seek="${from.toFixed(1)}" hidden>Hear them say it</button>` : '');
  })}</ol></div>`;
}

/** The part that changes while a call is live. The page swaps it in place. */
export function reportBody(d: ReportData, cfg: Config): Html {
  const { errand: e, brief: b } = d;
  const over = isOver(e.status);
  const began = new Date(e.startedAt ?? e.createdAt);
  const when = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: d.zone, ...o }).format(began);
  const since = (at: Date | string) => clockTime(Math.max(0, (ms(at) - began.getTime()) / 1000));
  const hold = d.report?.hold_seconds ?? 0;
  const box = (yes: boolean, text: string) => h`<li class="${yes ? 'yes' : 'no'}"><b aria-hidden="true">${yes ? 'x' : ''}</b><span>${text}${yes ? '' : h`<span class="sr">: no</span>`}</span></li>`;
  const recording = d.legs.find((l) => l.recordingUrl)?.recordingUrl;
  const from = d.handoff ? ms(d.handoff.detected_at) - 1000 : Infinity;
  const talk = d.lines.filter((l) => ms(l.at) >= from);
  const before = d.lines.filter((l) => ms(l.at) < from);
  const named = b.targetLabel !== UNNAMED;
  const heldSince = e.runtime.holdStartedAt && e.status === 'on_hold' ? Math.max(0, (d.now - ms(e.runtime.holdStartedAt)) / 1000) : null;

  const slip = h`<article class="slip"><div class="slip-top"><h1>${over ? 'While you were out' : 'While you’re out'}</h1></div>
<dl class="fields">
<div class="field"><dt>For</dt><dd>${maskPhone(d.phone)}</dd></div>
<div class="field"><dt>${when({ month: 'long', day: 'numeric' })}</dt><dd>${when({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}</dd></div>
<div class="field wide"><dt>Called</dt><dd>${named ? h`${b.targetLabel}<br>` : ''}${showPhone(b.target)}</dd></div>
<div class="field wide"><dt>${over ? 'What you needed' : 'What you need'}</dt><dd>${sentence(toYou(b.need))}${b.preferredOutcome ? ` ${sentence(`Ask about ${toYou(b.preferredOutcome)}`)}` : ''}</dd></div>
${b.forbidden.length ? h`<div class="field wide"><dt>Rules for me</dt><dd>${b.forbidden.map((f) => sentence(toYou(f))).join(' ')}</dd></div>` : ''}</dl>
<ul class="boxes">${box(d.menus.length > 0, 'Worked the menu')}${box(hold >= 5 || !!d.holds.length, over && hold >= 5 ? `Held ${clockTime(hold)}` : 'Waited on hold')}${box(d.handoff?.first_words && e.runtime.handoffReason === 'human', 'A person answered')}${box(!!d.handoff?.bridge_started_at, 'Connected you')}</ul>
${over ? h`<div class="message"><h2>Message</h2><p>${d.report?.summary ?? OUTCOME_TEXT[e.outcome!]}</p>
${e.reference ? h`<div class="ref"><span>Reference number</span><strong>${e.reference}</strong><button type="button" class="link" data-copy="${e.reference}">Copy</button></div>` : ''}
${d.handoff?.callback_number_taken ? h`<div class="ref"><span>Call them back on</span><strong><a href="tel:${d.handoff.callback_number_taken}">${showPhone(d.handoff.callback_number_taken)}</a></strong></div>` : ''}</div>` : ''}${promised(d, cfg)}</article>`;

  const base = d.shared ?? `/r/${e.token}`;
  const actions = over && !d.shared ? h`<div class="actions after">
<a class="button${d.promises.some((p) => p.status === 'broken' && !d.quoted.has(p.id)) ? ' quiet' : ''}" href="/r/${e.token}/again">Call them again</a>
<form method="post" action="/r/${e.token}/remind"><button class="quiet">Remind me tomorrow</button></form>
<button type="button" class="quiet" data-url="${d.shareUrl}" data-share="Report: ${named ? b.targetLabel : showPhone(b.target)}" hidden>Share</button></div>` : '';

  return h`<div class="report-grid"><div class="side">${slip}${actions}</div><div class="main">
${over ? h`<h2 class="outcome">${OUTCOME_TEXT[e.outcome!]}</h2>`
    : h`<section class="now"><h2 class="outcome"><span class="live-dot"></span>${STATUS_TEXT[e.status]}</h2>
${heldSince !== null ? h`<p class="clock typed" data-count="${Math.round(heldSince)}">${clockTime(heldSince)}</p>` : ''}
${d.shared ? '' : h`<p>${LIVE_TEXT[e.status]}</p><form method="post" action="/r/${e.token}/stop"><button class="stop">Stop this call</button></form>`}</section>`}
${recording ? h`<section><h2>Recording</h2><audio controls preload="metadata" src="${base}/recording"></audio><div class="under"><p class="muted">Starts after they were told the call is recorded. ${e.disputedAt ? 'Kept until you delete it.' : `Deleted after ${cfg.RETENTION_DAYS} days.`}</p>${e.disputedAt || d.shared ? '' : h`<form method="post" action="/r/${e.token}/keep"><button class="link">Keep this recording</button></form>`}</div></section>` : ''}
${talk.length ? h`<section><h2>The conversation</h2><div class="lines">${feed(talk, since)}</div></section>` : ''}
${over ? lanes(d) : ''}
${before.length ? h`<section><details${talk.length ? '' : h` open`}><summary>${talk.length ? 'Before a person answered' : over ? 'What I heard' : 'What I hear'}</summary>
<div class="lines">${feed(withKeys(before, d.menus), since)}</div></details></section>` : ''}
${over ? h`<section class="end"><a href="${base}/transcript.txt">Download the transcript</a>${d.shared ? '' : h`<a class="danger" href="/r/${e.token}/delete">Delete this call</a>`}</section>` : ''}
</div></div>`;
}
/** Marks each key press in the running transcript, and how sure it was. */
function withKeys(lines: ReportData['lines'], menus: any[]) {
  let i = 0;
  return lines.map((l) => {
    if (l.speaker !== 'event' || !l.text.startsWith('Pressed ')) return l;
    const m = menus[i++];
    return !m ? l : { ...l, text: h`<kbd>${m.chosen_digit}</kbd> ${sentence(m.chosen_label).replace(/\.$/, '')}${m.chosen_by === 'learned' ? ', remembered from last time' : m.confidence < 0.5 ? ', a guess' : ''}` };
  });
}
const LIVE_TEXT: Partial<Record<Errand['status'], string>> = {
  queued: 'Starting your call.', dialing: 'Waiting for them to answer.', in_menu: 'Listening to the options and pressing the keys that lead to a person.',
  on_hold: 'You can close this page. I will ring you when a person picks up.', human_detected: 'I am telling them who I am.',
  bridging: 'A person is on the line. Pick up your phone.', connected: 'You are on the line with them. The report is ready when you hang up.',
};

export function report(d: ReportData, cfg: Config, notice?: string, ringing = false): string {
  const { errand: e, brief: b } = d;
  const over = isOver(e.status);
  const fresh = over && (d.soon || d.now - ms(e.endedAt!) < 30_000);
  const name = b.targetLabel === UNNAMED ? showPhone(b.target) : b.targetLabel;
  return page(`${over ? OUTCOME_TEXT[e.outcome!] : STATUS_TEXT[e.status]}: ${name}`, h`${top(cfg)}
<main id="main" class="wrap report">${notice ? h`<p class="notice" role="status">${notice}</p>` : ''}
<div${d.shared || (over && !fresh && !ringing) ? '' : h` data-live="/r/${e.token}/live${ringing ? '?ring' : ''}"`}>${reportBody(d, cfg)}</div></main>${foot(cfg)}`, { cls: 'plain-page', ...(over ? {} : { refresh: 5 }) });
}

export function confirmDelete(cfg: Config, token: string, label: string): string {
  return page('Delete this call: Hold My Call', h`${top(cfg)}<main id="main" class="wrap narrow"><h1>Delete this call?</h1>
<p class="lead">The recording, the transcript, the reference number and your request to ${label} are erased. This cannot be undone.</p>
<div class="actions"><form method="post" action="/r/${token}/delete"><button class="stop">Delete this call</button></form><a class="button quiet" href="/r/${token}">Keep it</a></div></main>${foot(cfg)}`, { cls: 'plain-page' });
}

/** Every call to a business is shown before it is made. */
export function confirmCall(cfg: Config, o: { token: string; action: string; label: string; need?: string; line?: string }): string {
  return page(`Call ${o.label}: Hold My Call`, h`${top(cfg)}<main id="main" class="wrap narrow"><h1>Call ${o.label} ${o.line ? 'back' : 'again'}?</h1>
${o.line ? h`<p class="lead">I will wait on hold and tell the next person this. Then I ring you.</p><blockquote>Hello, I am an automated assistant calling on behalf of a customer, who will join in a moment. ${o.line} Please stay on the line.</blockquote>` : h`<p class="lead">I will ask for the same thing as before: ${toYou(o.need!)}. I ring you when a person picks up.</p>`}
<div class="actions"><form method="post" action="${o.action}"><button>Call them now</button></form><a class="button quiet" href="/r/${o.token}">Not now</a></div></main>${foot(cfg)}`, { cls: 'plain-page' });
}

export function transcriptText(d: ReportData): string {
  const began = ms(d.errand.startedAt ?? d.errand.createdAt);
  return [`Hold My Call: ${d.brief.targetLabel}, ${showPhone(d.brief.target)}`, `Started ${new Date(began).toISOString()}`, d.errand.reference ? `Reference ${d.errand.reference}` : '', '',
    ...d.lines.map((l) => `${clockTime((ms(l.at) - began) / 1000).padStart(6)}  ${(HEARD[l.speaker] || '*').padEnd(10)} ${l.text}`)].join('\n') + '\n';
}
