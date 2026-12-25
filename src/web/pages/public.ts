import { renderSVG } from 'uqr';
import type { Config } from '../../config.js';
import type { Draft, DraftBody, Errand } from '../../domain/types.js';
import { showPhone } from '../../domain/phone.js';
import { OUTCOME_TEXT, isOver } from '../../domain/state.js';
import { plainHandoffLine, sentence, toYou } from '../../domain/words.js';
import { Html, h, page } from '../html.js';
import { STATUS_TEXT, foot, top } from './shared.js';

export type FormErrors = Partial<Record<'target' | 'need' | 'avoid' | 'account' | 'name', string>>;
/** target is what they typed here, not yet a checked number. */
export interface FormState { values: Partial<DraftBody>; errors: FormErrors; /** The slip this one replaces. */ edit?: string }

const canCallOthers = (cfg: Config) => cfg.OPEN_DIALING || cfg.ALLOWED_TARGETS.length > 0;

function form(cfg: Config, s: FormState): Html {
  const v = s.values;
  const err = (k: keyof FormErrors) => (s.errors[k] ? h`<span class="err" id="${k}-err">${s.errors[k]}</span>` : '');
  const aria = (k: keyof FormErrors) => (s.errors[k] ? h` aria-invalid="true" aria-describedby="${k}-err"` : '');
  const others = canCallOthers(cfg); const practice = !!cfg.MOCK_NUMBER;
  const picked = !others || (practice && (v.practice ?? true));
  return h`<form class="slip write" id="write" method="post" action="/start#write" novalidate>${s.edit ? h`<input type="hidden" name="edit" value="${s.edit}">` : ''}
<div class="slip-top"><h2>While you’re out</h2></div>
<div class="field"><span class="label" id="who">Call</span>
${practice && others ? h`<div class="pick" role="radiogroup" aria-labelledby="who"><label><input type="radio" name="who" value="practice"${picked ? h` checked` : ''}><span>The practice line</span></label><label><input type="radio" name="who" value="other"${picked ? '' : h` checked`}><span>A real business</span></label></div>` : h`<input type="hidden" name="who" value="${practice ? 'practice' : 'other'}">`}
${practice ? h`<p class="typed when-practice">Northwind Broadband <small>A made-up company with a real phone menu, for trying this out.</small></p>` : ''}
${others ? h`<div class="pair when-other"><label>Their number<input name="target" type="tel" autocomplete="off" value="${v.target}" placeholder="+1 212 555 0123"${aria('target')}></label><label>Their name<input name="label" autocomplete="off" maxlength="60" value="${v.label}" placeholder="Acme Appliances"></label></div>${cfg.OPEN_DIALING ? '' : h`<p class="hint when-other">While this is being tested, I can only call a few businesses that have agreed to it. To try it now, choose the practice line.</p>`}${err('target')}` : ''}</div>
<div class="field"><label>What you need<textarea name="need" rows="2" maxlength="300" required placeholder="Chase my refund for a billing dispute"${aria('need')}>${v.need}</textarea></label>${err('need')}</div>
<div class="field"><label>Rules for me<input name="avoid" maxlength="200" value="${v.avoid}" placeholder="Don’t say I’m moving"${aria('avoid')}></label>${err('avoid')}</div>
<details class="field"${v.name || v.account || s.errors.account || s.errors.name ? h` open` : ''}><summary>Add a name or account number</summary><div class="pair"><label>Your name<input name="name" autocomplete="name" maxlength="60" value="${v.name}"${aria('name')}></label><label>Account or order number<input name="account" autocomplete="off" maxlength="40" value="${v.account}"${aria('account')}></label></div>${err('name')}${err('account')}<p class="hint">I share these only if they ask. Never put a password, card number or date of birth here.</p></details>
<div class="slip-end"><button>Hand over this call</button><p>Next, one quick call from your phone to confirm.</p></div></form>`;
}

/** Times and words from a run against the practice line. */
const SAMPLE: [string, string, string][] = [
  ['0:00', 'you', 'You hang up. I dial Northwind Broadband.'],
  ['0:24', 'menu', '“To change or cancel your service, press 4.” I press 4, then 3.'],
  ['0:46', 'hold', '“Please hold while we connect you to the next available advisor.”'],
  ['1:35', 'hold', '“Your call is important to us.” That is a recording. I keep waiting.'],
  ['2:18', 'them', '“Hello, Northwind cancellations, this is Maya. How can I help?”'],
  ['2:18', 'me', 'I tell Maya who I am and what you need. Your phone starts ringing.'],
  ['2:29', 'you', 'You pick up. Maya is on the line, and I leave.'],
  ['3:15', 'them', '“Your cancellation reference is NW83039.” I write it down for you.'],
];

export function landing(cfg: Config, o: { form?: FormState; notice?: string } = {}): string {
  const number = showPhone(cfg.MAIN_NUMBER);
  const seg = (cls: string, flex: number, text = '') => h`<span class="${cls}" style="flex:${flex}">${text}</span>`;
  return page('Hold My Call: hang up, I’ll hold', h`${top(cfg, true)}
<main id="main">
<section class="hero"><div class="wrap">
<div class="pitch"><h1>Hang up.<br>I’ll hold.</h1>
<p>Tell me who you need to reach. I call them, work the menu and wait through the music. When a person picks up, your phone rings and they are on the line. If they promise you something, I check that it happens.</p>
<p class="or">Rather talk? Call <a href="tel:${cfg.MAIN_NUMBER}">${number}</a> and say it in one breath.</p></div>
${form(cfg, o.form ?? { values: {}, errors: {} })}
</div></section>

<section class="wrap block"><h2>A fifteen minute call takes four minutes of yours</h2>
<dl class="lanes">
<dt>You</dt><dd class="lane" aria-label="You talk for 40 seconds at the start and again when a person answers">${seg('talk', 4)}${seg('free', 74, 'Get on with your day')}${seg('talk', 22, 'You talk')}</dd>
<dt>Hold My Call</dt><dd class="lane" aria-label="The assistant takes the brief, works the menu, holds, then leaves">${seg('talk', 4)}${seg('menu', 9, 'Menu')}${seg('hold', 65, 'On hold')}${seg('free', 22)}</dd></dl><p class="muted">An example, with eleven minutes of menu and hold.</p></section>

<section class="wrap block two how" id="how"><div><h2>What happens after you hang up</h2>
<p>This is a run against the practice line, with its real times. The hold was a minute and a half. Yours may be longer. I wait for up to ${cfg.MAX_HOLD_MINUTES} minutes.</p></div>
<ol class="run">${SAMPLE.map(([t, who, text]) => h`<li class="${who}"><time>${t}</time><p>${text}</p></li>`)}</ol>
<div class="slip sample"><div class="slip-top"><h3>While you were out</h3></div><dl class="fields"><div class="field wide"><dt>Called</dt><dd>Northwind Broadband</dd></div></dl>
<ul class="boxes">${['Worked the menu', 'Held 1:32', 'A person answered', 'Connected you'].map((t) => h`<li><b aria-hidden="true">x</b>${t}</li>`)}</ul>
<div class="message"><div class="ref"><span>Reference number</span><strong>NW83039</strong></div><p class="after-ref">Your report also has the ${cfg.RECORDING ? 'recording, the ' : ''}transcript and anything they promised.</p></div></div></section>

<section class="wrap block two word" id="promises"><div class="slip sample"><div class="slip-top"><h3>What they promised</h3></div><div class="promised"><ol><li><q>The refund will reach you within five working days</q><p class="by">Priya, Tuesday, December 15. Due by Tuesday, December 22.</p><strong class="stamped">Not kept</strong></li></ol></div></div>
<div><h2>And when it doesn’t happen?</h2>
<p>I write down what they said they would do, who said it and when it is due. When the day has passed I ring and ask you if it happened. If it did not, I call them back, wait on hold again, and say this to whoever answers:</p>
<blockquote>On Tuesday, December 15, Priya on your team told them, and I quote: ‘The refund will reach you within five working days.’ That has not happened. The reference is NW79480.</blockquote>
<p>Then your phone rings, and you do not have to start again.</p></div></section>

<section class="says"><div class="wrap two"><div><h2>What they hear from me</h2>
<blockquote>Hello, I am an automated assistant calling on behalf of a customer, who will join in a moment.${cfg.RECORDING ? ' This call is recorded.' : ''} They would like to cancel their broadband. Please stay on the line.</blockquote></div>
<div><h2>What I leave to you</h2><ul class="plain">
<li>Saying yes. I never accept an offer, agree to a fee or make a payment.</li>
<li>Proving who you are. I never pretend to be you, and never give a password, code, card number or date of birth.</li>
<li>Emergency, crisis and government identity lines. Call those yourself.</li></ul></div></div></section>

<section class="wrap block two" id="questions"><h2>Questions</h2><div class="faq">
<details><summary>What if I miss your call?</summary><p>I ask the person for a direct number and a reference, thank them, and put both in your report.</p></details>
<details><summary>Can you get through any phone menu?</summary><p>No. Most menus work, and some will beat me. When that happens I stop, tell you what went wrong, and you can try again. I remember the paths that worked.</p></details>
<details><summary>Who can I call?</summary><p>${cfg.OPEN_DIALING ? 'Most businesses, one at a time, during daytime hours where they are. If a business asks me not to call, I stop for good.' : cfg.ALLOWED_TARGETS.length ? 'The practice line, and a short list of businesses while this is being tested.' : 'Only the practice line for now, while this is being tested.'}</p></details>
<details><summary>What do you keep?</summary><p>${cfg.RECORDING ? 'The recording, which starts after the other person has been told, and the transcript.' : 'The transcript.'} Both are deleted after ${cfg.RETENTION_DAYS} days, or as soon as you press delete on your report. <a href="/privacy">Read the privacy page</a>.</p></details>
<details><summary>What does it cost?</summary><p>I do not charge you. Your phone company may charge for your call to me, at its usual rate. There is a daily limit for each phone.</p></details>
<details><summary>Do I need an app or an account?</summary><p>No. Your phone number is enough, and your report opens with a private link.</p></details></div></section>

<section class="wrap block two" id="report"><div><h2>Read a report</h2><p>You hear the code at the end of the call where you hand it over.</p></div><div>
${o.notice ? h`<p class="notice" role="alert">${o.notice}</p>` : ''}
<form class="lookup" method="post" action="/lookup#report">
<label>Report code<input class="typed" name="code" inputmode="numeric" autocomplete="off" pattern="[0-9 ]{6,11}" required placeholder="482913"></label>
<label>Last 4 of your phone<input class="typed" name="last4" inputmode="numeric" autocomplete="off" pattern="[0-9]{4}" required placeholder="0142"></label>
<button class="quiet">Open report</button></form></div></section>
</main>${foot(cfg)}`, { cls: 'home', share: { url: `${cfg.PUBLIC_URL}/`, image: `${cfg.PUBLIC_URL}/assets/share.png`, description: 'Tell me who you need to reach. I call them, work the menu, wait on hold, and ring you when a person picks up.' } });
}

export function confirm(cfg: Config, d: Draft): string {
  const b = d.body;
  // Commas are pauses, long enough for the call to connect before the code is keyed.
  const tel = `tel:${cfg.MAIN_NUMBER},,,${d.code}`;
  const qr = new Html(renderSVG(tel, { border: 2, whiteColor: '#ffffff', blackColor: '#1b2547' }));
  return page('Confirm your call: Hold My Call', h`${top(cfg)}
<main id="main" class="wrap confirm" data-watch="/start/${d.token}/state">
<div class="step"><h1>Now call me from your phone</h1>
<p>I will read this back, and start when you say yes. It also shows me which phone to ring when a person answers${cfg.CHECK_BACK ? ', and on the day anything they promise you is due' : ''}.</p>
<div class="call-in"><a class="button big" href="${tel}">Call and confirm</a>
<div class="qr" role="img" aria-label="Scan with your phone’s camera to place the call">${qr}</div>
<div class="by-hand"><p class="only-wide">Scan with your phone’s camera, or call</p><p class="only-narrow">Or dial it yourself:</p><p class="typed number">${showPhone(cfg.MAIN_NUMBER)}</p><p>and key in this code</p><p class="typed code">${d.code}</p></div></div>
<p class="waiting" role="status"><span class="live-dot"></span>Waiting for your call. This page moves on by itself.</p>
<p class="muted">The code works for 30 minutes. Nobody is called until you confirm.</p></div>
<article class="slip"><div class="slip-top"><h2>While you’re out</h2></div><dl class="fields">
<div class="field wide"><dt>Call</dt><dd>${b.label ? `${b.label}, ` : ''}${showPhone(b.target)}</dd></div>
<div class="field wide"><dt>What you need</dt><dd>${sentence(b.need)}</dd></div>
${b.avoid ? h`<div class="field wide"><dt>Rules for me</dt><dd>${sentence(b.avoid)}</dd></div>` : ''}
<div class="field wide"><dt>What I will tell them, more or less</dt><dd>“${plainHandoffLine({ need: b.need, preferredOutcome: null, forbidden: b.avoid ? [b.avoid] : [] })}”</dd></div>
${b.name ? h`<div class="field wide"><dt>Your name</dt><dd>${b.name}</dd></div>` : ''}${b.account ? h`<div class="field wide"><dt>Account or order number</dt><dd>${b.account}</dd></div>` : ''}
</dl><div class="slip-end"><a href="/?edit=${d.token}#write">Change something</a></div></article></main>${foot(cfg)}`, { cls: 'plain-page', refresh: 5 });
}

export function calls(cfg: Config, list: { e: Errand; label: string; need: string; zone: string }[]): string {
  const day = (d: Date, timeZone: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone }).format(d);
  return page('Your calls: Hold My Call', h`${top(cfg)}<main id="main" class="wrap narrow"><h1>Your calls</h1>
${list.length ? h`<ul class="calls-list">${list.map(({ e, label, need, zone }) => h`<li><a href="/r/${e.token}"><time>${day(new Date(e.createdAt), zone)}</time><span><b>${label}</b><span>${sentence(toYou(need))}</span></span><span class="result">${isOver(e.status) ? OUTCOME_TEXT[e.outcome!] : h`<span class="live-dot"></span>${STATUS_TEXT[e.status]}`}${e.reference ? h`<strong class="typed">${e.reference}</strong>` : ''}</span></a></li>`)}</ul>
<p class="muted">These are the calls you started or opened in this browser. Other devices do not show them.</p>
<div class="actions"><a class="button" href="/#write">Hand over another call</a><form method="post" action="/calls/clear"><button class="quiet">Clear this list</button></form></div>`
    : h`<p class="lead">Nothing here yet. Calls you hand over in this browser are listed here, so you can find their reports again.</p><div class="actions"><a class="button" href="/#write">Hand over a call</a><a class="button quiet" href="/#report">Open a report with a code</a></div>`}</main>${foot(cfg)}`, { cls: 'plain-page' });
}

export function message(cfg: Config, title: string, text: string): string {
  return page(`${title}: Hold My Call`, h`${top(cfg)}<main id="main" class="wrap narrow"><h1>${title}</h1><p class="lead">${text}</p><div class="actions"><a class="button" href="/">Go to the start page</a></div></main>${foot(cfg)}`, { cls: 'plain-page' });
}

const contact = (cfg: Config) => (cfg.CONTACT_EMAIL ? h`<a href="mailto:${cfg.CONTACT_EMAIL}">${cfg.CONTACT_EMAIL}</a>` : 'the person who runs this line');
const legal = (cfg: Config, title: string, path: string, description: string, body: Html) => page(`${title}: Hold My Call`, h`${top(cfg)}<main id="main" class="wrap narrow prose"><h1>${title}</h1>${body}</main>${foot(cfg)}`, { cls: 'plain-page', share: { url: `${cfg.PUBLIC_URL}${path}`, description, image: `${cfg.PUBLIC_URL}/assets/share.png` } });

export const privacy = (cfg: Config): string => legal(cfg, 'Privacy', '/privacy', 'What Hold My Call keeps, for how long, and how to delete it.', h`
<p class="lead">I keep what is needed to make your call and prove what was said, for ${cfg.RETENTION_DAYS} days. You can delete it sooner.</p>
<p>In this page, “we” is ${cfg.OPERATOR_NAME ?? 'the person or company running this copy of Hold My Call'}.</p>
<h2>What we keep</h2><ul>
<li><b>Your phone number</b>, so I can ring you back, and your name if you give it.</li>
<li><b>Your request:</b> who to call, what you need, and any account or order number you add. Account numbers are encrypted.</li>
<li><b>The call:</b> the menu, the transcript, times${cfg.RECORDING ? ', and a recording that starts after the other person has been told' : ''}.</li>
<li><b>What they promised you:</b> their words, the name they gave and the date${cfg.CHECK_BACK ? ', so I can ring you and ask if it happened' : ''}.</li>
<li><b>What the call cost</b> and a log of what was done, without your words in it.</li></ul>
<h2>What we do not keep</h2><p>I do not ask for passwords, one-time codes, card numbers or dates of birth, and I refuse them if offered. If you say one to the business after you are connected, it may be in the recording and the transcript. Card numbers are removed from the transcript.</p>
<h2>Who else handles it</h2><ul><li><b>The business you asked me to call</b> hears your request, and your name or account number if they ask.</li>
<li><b>Twilio</b> carries the calls${cfg.RECORDING ? ', stores the recording' : ''} and turns speech into text.</li>
${cfg.ANTHROPIC_API_KEY ? h`<li><b>Anthropic</b> provides the language model that reads unusual menus and writes your summary. It receives the words of the call, not the sound.</li>` : ''}</ul>
<p>We do not sell your information or use it for advertising.</p>
<h2>How long</h2><p>Recordings, transcripts and account numbers are deleted after ${cfg.RETENTION_DAYS} days, unless you press “Keep this recording”. Your request, the summary, the reference number and what they promised stay in your report until you delete it. To delete a call now, open its report and press “Delete this call”. How it ended, what it cost and which phone number asked for it are kept after that, for our accounts and to prevent misuse.</p>
<h2>Cookies</h2><p>One, called <code>calls</code>. It remembers which reports belong to this browser. There is no tracking.</p>
<h2>Links</h2><p>“Share” makes a link that lets people read and hear a report but change nothing. The address of the report itself can also delete it and place calls, so keep that one to yourself.</p>
<h2>Contact</h2><p>To see, correct or delete anything else, write to ${contact(cfg)}.</p>`);

export const terms = (cfg: Config): string => legal(cfg, 'Terms', '/terms', 'What Hold My Call will do, and what it asks of you.', h`
<p class="lead">I get you to a person without the hold, and give you a record of the call. I do not settle the matter for you.</p>
<p>In this page, “we” is ${cfg.OPERATOR_NAME ?? 'the person or company running this copy of Hold My Call'}.</p>
<h2>What you agree to</h2><ul>
<li>You are calling for yourself, or for someone who has asked you to.</li>
<li>You ask for one ordinary call at a time. No sales, surveys, harassment or bulk calling.</li>
<li>You use a phone that belongs to you or that you are allowed to use.</li>
${cfg.RECORDING ? h`<li>The call is recorded after everyone has been told. The rules on recording differ from place to place, and you are responsible for how you use the recording.</li>` : ''}</ul>
<h2>What I do</h2><ul><li>Say that I am an automated assistant, on every call.</li><li>Speak only to pass on your request, answer simple questions about it and ask people to wait.</li>${cfg.CHECK_BACK ? h`<li>If a business promises you something, ring you when it is due to ask if it happened, twice at most. Tell me to stop on that call or on your report, and I will.</li>` : ''}<li>Hang up if I am asked to, and never call that number again.</li></ul>
<h2>What can go wrong</h2><p>Menus change, lines drop and I can mishear. I may miss a person or ring you for a recording. Check anything important in the recording or with the business, and do not rely on me for something urgent. <b>Never use this for an emergency.</b></p>
<h2>Limits</h2><p>Calls stop after ${cfg.MAX_HOLD_MINUTES} minutes on hold. There is a daily limit for each phone, and we may block a phone that is used to bother people.</p>
<h2>Contact</h2><p>Questions go to ${contact(cfg)}.</p>`);
