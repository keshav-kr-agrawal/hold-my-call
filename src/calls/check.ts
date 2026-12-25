import type { WebSocket } from 'ws';
import { TIMING } from '../config.js';
import { Timers, clock } from '../clock.js';
import { Relay, type Setup } from '../telephony/relay.js';
import { isVoicemail, readAnswer, type Answer } from '../brain/promises.js';
import { sayDay } from '../domain/days.js';
import { zoneOf } from '../domain/phone.js';
import type { Brief, Promised } from '../domain/types.js';
import type { Switchboard } from './switchboard.js';

/**
 * The call on the day a promise runs out: "Priya said the refund would reach you within five working days. Did it?"
 * If not, it offers to ring them back and tell the next person exactly that.
 */
export class CheckSession {
  private relay: Relay;
  private timers = new Timers();
  private p: Promised | null = null;
  private brief: Brief | null = null;
  private stage: 'greet' | 'happened' | 'chase' | 'done' = 'greet';
  private question = '';
  private silences = 0;
  private unclear = 0;

  constructor(ws: WebSocket, private sb: Switchboard) {
    this.relay = new Relay(ws, {
      onSetup: (s) => this.setup(s),
      onPartial: () => this.timers.clear('silence'),
      onSpeech: (t) => (this.stage === 'greet' && isVoicemail(t) ? this.leave() : this.heard(readAnswer(t))),
      onDigit: (d) => (d === '1' ? this.heard('yes') : d === '2' ? this.heard('no') : d === '9' ? this.heard('stop') : undefined),
      onClose: () => this.timers.clearAll(),
    }, sb.d.log);
  }
  private get repo() { return this.sb.d.repo; }

  private async setup(s: Setup) {
    const id = s.customParameters?.p ?? '';
    if (!this.sb.d.vault.verify(`check:${id}`, s.customParameters?.sig ?? '')) return void this.relay.end({ reason: 'over' });
    this.p = await this.repo.promise(id);
    const e = this.p && await this.repo.errand(this.p.errandId);
    if (!this.p || !e || this.p.status === 'dropped') return void this.relay.end({ reason: 'over' });
    this.brief = await this.repo.brief(e.briefId);
    // Not even the name of the business until someone has answered: this may be a voicemail, or somebody else's hand on the phone.
    this.ask(`Hello, this is Hold My Call, the automated assistant. I said I would check back on a call you asked me to make. Is now a good time?`);
  }

  private ask(text: string) {
    this.question = text;
    this.relay.say(text);
    this.timers.set('silence', TIMING.silenceReprompt + this.relay.busyFor, () => {
      if (this.stage === 'done') return;
      if (++this.silences >= 2) return this.close('I cannot hear you, so I will let you go. Your report has a button for this too. Goodbye.');
      this.ask(this.question);
    });
  }
  private close(text: string) {
    this.stage = 'done';
    this.timers.clearAll();
    this.relay.say(text, { interruptible: false });
    this.sb.background(this.relay.end({ reason: 'goodbye' }));
  }

  /** A recording gets no message at all. */
  private leave() { this.stage = 'done'; this.timers.clearAll(); this.sb.background(this.relay.end({ reason: 'voicemail' })); }

  private async heard(a: Answer): Promise<void> {
    if (this.stage === 'done' || !this.p || !this.brief) return;
    this.timers.clear('silence');
    this.silences = 0;
    if (a === 'hello') { if (!this.relay.busyFor) this.ask(this.question); return; }
    if (a === 'stop') {
      await this.repo.settlePromise(this.p.id, this.stage === 'chase' ? 'broken' : 'dropped');
      return this.close('All right, I will not ring you about this again. Goodbye.');
    }
    if (this.stage === 'greet') {
      if (a === 'later' || a === 'no') return this.tomorrow();
      if (a !== 'yes') {
        // Somebody else may have picked up, so say no more than this until they agree.
        if (++this.unclear >= 2) return this.close('I will try another time. Goodbye.');
        return this.ask('This is an automated call for the person who asked me to ring a business for them. If that is you, say yes to go on, or not now.');
      }
      this.unclear = 0;
      this.stage = 'happened';
      const day = sayDay(this.p.saidAt, await zoneOf((await this.repo.user(this.brief.userId)).phone));
      const said = this.p.quote.replace(/[.\s]+$/, '');
      const early = this.sb.hurries(this.brief) && this.p.dueAt.getTime() > clock.ms();
      const pretend = early ? `This was the practice line, so let's pretend it is already ${sayDay(new Date(this.p.dueAt.getTime() + 1000), await zoneOf((await this.repo.user(this.brief.userId)).phone))}. ` : '';
      return this.ask(`${pretend}On ${day}, ${this.p.who ? `${this.p.who} at ${this.brief.targetLabel}` : this.brief.targetLabel} told you: "${said}." ${this.p.dated ? 'That time is up.' : 'They gave no date.'} Has it happened?`);
    }
    if (this.stage === 'happened') {
      if (a === 'yes') { await this.repo.settlePromise(this.p.id, 'kept'); return this.close('Good. I have marked it as kept. Goodbye.'); }
      if (a === 'later') return this.tomorrow();
      if (a === 'no') {
        await this.repo.settlePromise(this.p.id, 'broken');
        this.stage = 'chase';
        return this.ask('Then you should not have to start again. Shall I ring them now, wait on hold, and tell the next person exactly what was said? Say yes, or not now.');
      }
    } else {
      if (a === 'yes') {
        const { errand, verdict } = await this.sb.chase(this.p.id, 'user');
        if (!verdict.ok || !errand) return this.close(`${verdict.ok ? '' : verdict.say} You can start it from your report whenever you like. Goodbye.`);
        await this.repo.audit('user', 'brief.confirm', 'brief', errand.briefId, { by: 'phone' });
        return this.close('I am dialling now. Hang up, and I will ring you when a person picks up.');
      }
      if (a === 'no' || a === 'later') return this.close('All right. Your report has a button for it whenever you are ready. Goodbye.');
    }
    if (++this.unclear >= 3) return this.close('I am having trouble following. Your report has buttons for this too. Goodbye.');
    this.ask(this.stage === 'chase' ? 'Shall I ring them now? Say yes, or not now.' : 'Did it happen? Say yes or no.');
  }

  private async tomorrow() {
    await this.repo.askAgain(this.p!.id, new Date(clock.ms() + 86_400_000));
    return this.close('No problem. I will ask you again tomorrow. Goodbye.');
  }
}
