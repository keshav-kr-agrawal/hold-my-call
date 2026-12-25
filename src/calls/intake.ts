import type { WebSocket } from 'ws';
import { TIMING } from '../config.js';
import { Timers, clock } from '../clock.js';
import { Relay, type Setup } from '../telephony/relay.js';
import { guessIntent, parseIntake, type IntakePatch } from '../brain/intake.js';
import { secretIn } from '../domain/secrets.js';
import { sayCode, sayPhone, spokenDigits } from '../domain/phone.js';
import { asErrand, join, minutes, toYou } from '../domain/words.js';
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import { UNNAMED } from '../domain/types.js';
import type { Brief, Errand, Identifier, Intent, User } from '../domain/types.js';
import type { Switchboard } from './switchboard.js';

interface Working {
  need?: string; intent?: Intent; target?: string; label?: string;
  identifiers: Identifier[]; forbidden: string[]; preferredOutcome?: string;
}
/** Wrong website codes by phone in the last hour. A slip is somebody's business, so nobody gets to guess for long. */
const wrongCodes = new Map<string, number[]>();

/** "order 4471" is an order number. "4471" alone is taken to be an account number. */
export function accountNumber(text: string): Identifier {
  const m = /^\s*(account|customer|order|policy|booking|reference|claim|ticket|membership|case|invoice)\b\s*(?:(?:number|no|id|ref)\b\.?)?[\s:#]*([A-Z0-9][A-Z0-9 -]*)$/i.exec(text);
  const label = m ? m[1]!.toLowerCase() : 'account';
  return { label: `${label} number`, value: (m ? m[2]! : text).toUpperCase().replace(/[^A-Z0-9-]/g, '') };
}
const HELP = 'In one breath, tell me what you need, which number to call, and anything I must not say or agree to.';

/** The caller's side: under forty seconds from "hello" to hanging up. */
export class IntakeSession {
  private relay: Relay;
  private timers = new Timers();
  private callSid = '';
  private from = '';
  private startedAt = clock.now();
  private user: User | null = null;
  private last: Brief | null = null;
  private active: Errand | null = null;
  private draft: Working = { identifiers: [], forbidden: [] };
  /** The website draft this call confirms, once its code has been given. */
  private fromWeb: string | null = null;
  private wrongCodes = 0;
  private stage: 'open' | 'confirm' | 'done' = 'open';
  private offeredLast = false;
  private keyed = '';
  private silences = 0;
  private confused = 0;

  constructor(ws: WebSocket, private sb: Switchboard) {
    this.relay = new Relay(ws, {
      onSetup: (s) => this.setup(s),
      onPartial: () => this.timers.clear('silence'),
      onSpeech: (t) => this.heard(t),
      onDigit: (d) => this.digit(d),
      onClose: () => this.timers.clearAll(),
    }, sb.d.log);
  }
  private get repo() { return this.sb.d.repo; }
  private get cfg() { return this.sb.d.cfg; }

  private async setup(s: Setup) {
    if (!this.sb.d.vault.verify(`intake:${s.callSid}`, s.customParameters?.sig ?? '')) return void this.relay.end({ reason: 'over' });
    this.callSid = s.callSid;
    this.from = s.from;
    if (!/^\+\d{8,15}$/.test(s.from)) return this.close('I need to see your number so I can ring you back. Please turn on caller ID and call again. Goodbye.');
    this.user = await this.repo.userByPhone(s.from);
    if (this.user.blockedAt) return this.close('This number cannot place calls. Goodbye.');
    this.active = await this.repo.activeErrand(this.user.id);
    this.last = await this.repo.lastBrief(this.user.id);
    if (s.connectionType === 'reconnect') return this.ask('Sorry, I lost you for a second. Say that again?');
    if (this.active) return this.ask(`${await this.progress(this.active)} Say cancel to stop it, or just hang up and I will keep going.`);
    if (this.last) {
      this.offeredLast = true;
      return this.ask(`Hold My Call. Same as last time, to ${this.sayNeed(this.last.need)} with ${this.last.targetLabel}? Or something new?`);
    }
    return this.ask(`This is Hold My Call, an automated assistant. I wait on hold so you don't have to. ${HELP}`);
  }

  private sayNeed = (need: string) => toYou(asErrand(need));

  private async progress(e: Errand): Promise<string> {
    const b = await this.repo.brief(e.briefId);
    switch (e.status) {
      case 'on_hold': return `I am on hold with ${b.targetLabel}, ${minutes(this.sb.heldFor(e))} so far.`;
      case 'in_menu': return `I am working through the menu at ${b.targetLabel}.`;
      case 'human_detected': case 'bridging': return `A person has picked up at ${b.targetLabel}. Hang up and I will ring you right now.`;
      default: return `I am calling ${b.targetLabel} for you now.`;
    }
  }

  private ask(text: string) {
    this.relay.say(text);
    this.timers.set('silence', TIMING.silenceReprompt + this.relay.busyFor, () => {
      if (this.stage === 'done') return;
      if (++this.silences >= 3) return this.close('I cannot hear you, so I will let you go. Call back any time.');
      this.ask(this.stage === 'confirm' ? 'Shall I make the call? Say yes, or tell me what to change.' : this.missing());
    });
  }
  private close(text: string) {
    this.stage = 'done';
    this.timers.clearAll();
    this.relay.say(text, { interruptible: false });
    this.sb.background(this.relay.end({ reason: 'goodbye' }));
  }

  private digit(d: string) {
    if (this.stage === 'done') return;
    this.timers.clear('silence');
    if (this.stage === 'confirm' && !this.keyed && d === '1') return this.confirmed();
    if (d === '#') { const n = this.keyed; this.keyed = ''; this.timers.clear('keys'); return this.numberKeyed(n); }
    if (d === '*') { this.keyed = ''; return; }
    this.keyed += d;
    // Six digits are a code from the website, and people do not press pound after one. A phone number keeps going.
    this.timers.set('keys', this.keyed.length === 6 ? 1_500 : 4_000, () => {
      const n = this.keyed; this.keyed = '';
      if (n.length >= 6) this.sb.background(this.numberKeyed(n));
      else this.ask('That was not a full number. Key it in again, then press pound.');
    });
  }
  private async numberKeyed(digits: string) {
    if (digits.length === 6) return this.webCode(digits);
    const p = parsePhoneNumberFromString(digits, this.cfg.DEFAULT_COUNTRY as CountryCode) ?? parsePhoneNumberFromString(`+${digits}`);
    if (!p?.isPossible()) return this.ask('That does not look like a full phone number. Key it in again, then press pound.');
    this.draft.target = p.number;
    this.draft.label = undefined;
    return this.next();
  }

  /** They wrote it on the website. This call proves the phone is theirs, and gets the yes. */
  private async webCode(code: string): Promise<void> {
    if (!this.user) return;
    if (this.active) return this.ask('I can only make one call for you at a time. Say cancel to stop the current one first.');
    const tries = (wrongCodes.get(this.from) ?? []).filter((t) => t > clock.ms() - 3_600_000);
    const found = tries.length < 6 ? await this.repo.draftByCode(code) : null;
    if (!found) {
      wrongCodes.set(this.from, [...tries, clock.ms()]);
      if (++this.wrongCodes >= 3 || tries.length >= 6) return this.close('I cannot find that code either. Please check the website and call again. Goodbye.');
      return this.ask('I cannot find that code. Codes last thirty minutes. Key it in again, or just tell me what you need.');
    }
    const b = found.body;
    this.fromWeb = found.id;
    this.offeredLast = false;
    this.draft = {
      need: b.need, intent: guessIntent(b.need), target: b.target, label: b.label || undefined,
      identifiers: b.account ? [accountNumber(b.account)] : [], forbidden: b.avoid ? [b.avoid] : [],
    };
    if (b.name) { await this.repo.nameUser(this.user.id, b.name); this.user.name = b.name; }
    return this.next();
  }

  private async heard(text: string) {
    if (this.stage === 'done' || !this.user) return;
    const code = this.stage === 'open' ? /^\D*((?:\d\D?){6})\W*$/.exec(spokenDigits(text)) : null;
    if (code && /^(?:\W|my|the|code|is|it's|it|hi|hello)*$/i.test(spokenDigits(text).slice(0, spokenDigits(text).search(/\d/)))) return this.webCode(code[1]!.replace(/\D/g, ''));
    this.timers.clear('silence');
    this.silences = 0;
    const turn = parseIntake(text, { country: this.cfg.DEFAULT_COUNTRY, practiceNumber: this.cfg.MOCK_NUMBER });

    // Short answers never need a model. A full brief does better with one, and survives without it.
    if (turn.act === 'provide' || turn.act === 'unclear') {
      const m = await this.sb.d.brain.intake(text, { need: this.draft.need, waiting_for: this.stage === 'confirm' ? 'yes or no' : 'the errand' }, this.sb.usage(null, this.user.id));
      if (m) {
        turn.act = m.act === 'unclear' ? turn.act : m.act;
        // Phone numbers and shared identifiers come from the rules, which copy digits instead of recalling them.
        turn.patch = { ...turn.patch, ...m.patch, target: turn.patch.target, targetLabel: turn.patch.targetLabel ?? m.patch.targetLabel, identifiers: turn.patch.identifiers ?? m.patch.identifiers };
      }
    }

    switch (turn.act) {
      case 'cancel_call':
        if (this.active) { await this.sb.kill(this.active.id, 'user'); return this.close('Done. I have stopped that call. Goodbye.'); }
        if (this.stage === 'confirm') { this.draft = { identifiers: [], forbidden: [] }; this.stage = 'open'; return this.ask(`No problem, nothing was called. ${HELP}`); }
        if (/^\W*cancel\W*$/i.test(text)) return this.ask('Cancel what, and with whom? Tell me the service and the number to call.');
        return this.ask('There is no call running right now. What would you like me to do?');
      case 'status':
        return this.ask(this.active ? await this.progress((await this.repo.errand(this.active.id))!) : 'There is no call running right now. What would you like me to do?');
      case 'goodbye': return this.close('Goodbye.');
      case 'same_as_last': if (this.last) return this.useLast(); break;
      case 'new': this.offeredLast = false; return this.ask(HELP);
      case 'affirm':
        if (this.stage === 'confirm') return this.confirmed();
        if (this.offeredLast && this.last) return this.useLast();
        break;
      case 'deny':
        if (this.stage === 'confirm') { this.stage = 'open'; return this.ask('What should I change?'); }
        if (this.offeredLast) { this.offeredLast = false; return this.ask(HELP); }
        if (this.active) return this.close('All right, I will keep going. Goodbye.');
        break;
    }
    if (this.active) return this.ask('I can only make one call for you at a time. Say cancel to stop the current one first.');
    this.merge(turn.patch);
    if (turn.patch.name) { await this.repo.nameUser(this.user.id, turn.patch.name); this.user.name = turn.patch.name; }
    const warn = turn.secretOffered ? `I never pass on a ${turn.secretOffered}. You can give that yourself when I connect you. ` : '';
    return this.next(warn);
  }

  private useLast() {
    const l = this.last!;
    this.draft = { need: l.need, intent: l.intent, target: l.target, label: l.targetLabel, identifiers: l.identifiers, forbidden: l.forbidden, preferredOutcome: l.preferredOutcome ?? undefined };
    this.offeredLast = false;
    return this.next();
  }

  private merge(p: IntakePatch) {
    const d = this.draft;
    this.offeredLast = false;
    if (p.need) { d.need = p.need; d.intent = p.intent && p.intent !== 'other' ? p.intent : guessIntent(p.need); }
    if (p.target) { d.target = p.target; d.label = undefined; }
    if (p.targetLabel) d.label = p.targetLabel;
    if (p.preferredOutcome) d.preferredOutcome = p.preferredOutcome;
    for (const i of p.identifiers ?? []) {
      if (secretIn(i.label)) continue;
      d.identifiers = [...d.identifiers.filter((x) => x.label !== i.label), i].slice(0, 5);
    }
    d.forbidden = [...new Set([...d.forbidden, ...(p.forbidden ?? [])])].slice(0, 8);
  }

  private missing(): string {
    if (!this.draft.need && !this.draft.target) return HELP;
    if (!this.draft.target) return `Which number should I call? Say it, or key it in and press pound.${this.cfg.MOCK_NUMBER ? ' To try the practice business, say practice line.' : ''}`;
    return 'And what should I ask them for?';
  }

  private async next(prefix = ''): Promise<void> {
    const d = this.draft;
    if (!d.need || !d.target) {
      if (++this.confused > 5) return this.close(`${prefix}I am having trouble following. Please call back and try once more. Goodbye.`);
      return this.ask(prefix + this.missing());
    }
    // Say no before the read-back, not after it.
    const verdict = await this.sb.check(this.user!.id, d.target);
    if (!verdict.ok && verdict.outcome === 'not_allowed') { d.target = undefined; d.label = undefined; this.stage = 'open'; return this.ask(prefix + verdict.say); }
    this.stage = 'confirm';
    this.ask(prefix + this.readBack());
  }

  private readBack(): string {
    const d = this.draft;
    const who = d.label ? (d.target === this.cfg.MOCK_NUMBER ? d.label : `${d.label} on ${sayPhone(d.target!)}`) : sayPhone(d.target!);
    const parts = [`I will call ${who}, to ${this.sayNeed(d.need!)}${d.preferredOutcome ? `, and ask about ${toYou(d.preferredOutcome)}` : ''}.`];
    if (d.identifiers.length) parts.push(`I may share your ${join(d.identifiers.map((i) => `${i.label}, ${sayCode(i.value)}`))}.`);
    const rules = d.forbidden.filter((f) => !/\b(accept|agree(?: to)?|sign(?: up)?(?: for)?)\s+(?:to\s+)?(anything|any offers?)\b/i.test(f));
    parts.push(rules.length ? `I will not agree to anything, and I noted: ${join(rules.map(toYou))}.` : 'I will not agree to anything for you.');
    if (this.cfg.CHECK_BACK) parts.push(this.sb.hurries({ target: d.target! }) ? 'If they promise you something, I will ring you a minute after the call, as if the day had come, to check.' : 'If they promise you something by a date, I will ring you then to check.');
    parts.push(`${this.cfg.RECORDING ? 'The conversation will be recorded for you. ' : ''}Shall I go ahead?`);
    return parts.join(' ');
  }

  private async confirmed() {
    if (this.stage !== 'confirm') return;
    this.stage = 'done';
    this.timers.clearAll();
    const d = this.draft;
    const user = this.user!;
    const verdict = await this.sb.check(user.id, d.target!);
    if (!verdict.ok && verdict.outcome === 'not_allowed') return this.close(`${verdict.say} Goodbye.`);
    const brief = await this.repo.confirmBrief({
      userId: user.id, intent: d.intent ?? 'other', need: d.need!, target: d.target!, targetLabel: d.label ?? UNNAMED,
      identifiers: d.identifiers, forbidden: d.forbidden, preferredOutcome: d.preferredOutcome ?? null,
    });
    await this.repo.audit('user', 'brief.confirm', 'brief', brief.id, { need: brief.need, target: brief.target });
    const { errand, verdict: final } = await this.sb.submit(brief, 'user');
    if (this.fromWeb) await this.repo.draftBecame(this.fromWeb, errand.id);
    await this.repo.addLeg({ errandId: errand.id, role: 'user', callSid: this.callSid, from: this.from, to: this.cfg.MAIN_NUMBER, direction: 'inbound', startedAt: this.startedAt, answeredAt: this.startedAt, status: 'in-progress' });
    await this.repo.metric(errand.id, 'intake_ms', clock.ms() - this.startedAt.getTime());
    const code = `Your report code is ${sayCode(errand.code)}.`;
    if (!final.ok) return this.close(`${final.say} ${code} Goodbye.`);
    return this.close(`I am dialling now. Hang up and get on with your day. I will ring you when a person picks up. ${code}`);
  }
}
