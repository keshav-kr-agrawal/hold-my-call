import type { Config } from '../../config.js';
import type { Errand, Speaker } from '../../domain/types.js';
import { showPhone } from '../../domain/phone.js';
import { h, Html } from '../html.js';

export const STATUS_TEXT: Record<Errand['status'], string> = {
  queued: 'Getting ready', dialing: 'Dialling', in_menu: 'Working the menu', on_hold: 'On hold', human_detected: 'A person answered',
  bridging: 'Ringing you', connected: 'You are talking', completed: 'Finished', failed: 'Did not get through', abandoned: 'Stopped',
};
export const HEARD: Record<Speaker, string> = { line: 'Them', agent: 'Assistant', user: 'You', event: '' };

export const mark = h`<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><path d="M0 0h32v32H0z" fill="#f8ccd2"/><path d="M0 0h32v6H0z" fill="#b3202c"/><path d="M11.5 11v16M20.5 11v16" stroke="#1b2547" stroke-width="5"/></svg>`;

export const top = (cfg: Config, dark = false): Html => h`<header class="top${dark ? ' on-ink' : ''}"><div class="wrap">
<a class="brand" href="/">${mark}Hold My Call</a>
<nav aria-label="Main"><a href="/#how">How it works</a><a href="/#questions">Questions</a><a href="/calls">Your calls</a></nav>
<a class="top-number" href="tel:${cfg.MAIN_NUMBER}">${showPhone(cfg.MAIN_NUMBER)}</a></div></header>`;

export const foot = (cfg: Config): Html => h`<footer class="foot"><div class="wrap">
<div><a class="brand" href="/">${mark}Hold My Call</a><p>${cfg.OPERATOR_NAME ? `Run by ${cfg.OPERATOR_NAME}.` : 'An automated assistant that waits on hold for you.'}</p></div>
<nav aria-label="Footer"><a href="/calls">Your calls</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a>${cfg.CONTACT_EMAIL ? h`<a href="mailto:${cfg.CONTACT_EMAIL}">Contact</a>` : ''}</nav></div></footer>`;

export const feed = (lines: { at?: Date; speaker: Speaker; text: string | Html }[], since?: (d: Date) => string): Html[] =>
  lines.map((l) => {
    const time = since && l.at ? h`<time>${since(l.at)}</time>` : '';
    return l.speaker === 'event' ? h`<div class="event">${time}<p>${l.text}</p></div>` : h`<div class="${l.speaker}">${time}<b>${HEARD[l.speaker]}</b><p>${l.text}</p></div>`;
  });
