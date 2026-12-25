import type { WebSocket } from 'ws';
import { TIMING } from '../config.js';
import { Timers, clock } from '../clock.js';
import { Relay, type Setup } from '../telephony/relay.js';
import { REP, businessName, findReference, identifierAsked, listen, plain, similar, type Heard } from '../brain/listen.js';
import { LEADS_NOWHERE, chooseByRules, chooseFallback, recall, spokenAnswer, type Choice, type LearnedNode } from '../brain/menu.js';
import { safeToSay } from '../brain/llm.js';
import { secretIn } from '../domain/secrets.js';
import { findPhone, sayCode, showPhone } from '../domain/phone.js';
import { minutes, plainHandoffLine, speechMs } from '../domain/words.js';
import { mayRecord } from '../domain/policy.js';
import { isOver } from '../domain/state.js';
import { UNNAMED } from '../domain/types.js';
import type { Brief, HoldKind, Identifier, MenuOption, Outcome, Runtime, Status, User } from '../domain/types.js';
import type { Switchboard } from './switchboard.js';

const KEEP_WARM = ['They are joining now. Thank you for waiting.', 'Still connecting them, just a few more seconds.', 'Thank you for your patience, they are almost here.'];
const MAX_MENU_STEPS = 10;
/** Above this, the rules press the key without asking a model. */
const SURE = 0.72;

/** The agent's ear and mouth on the business's line, from the first ring to the handover. */
export class AgentSession {
  private relay: Relay;
  private timers = new Timers();
  private errandId = '';
  private brief!: Brief;
  private user!: User;
  private status: Status = 'dialing';
  private rt: Runtime = {};
  private callSid = '';
  private legId = '';

  private menu: { text: string; options: MenuOption[] } | null = null;
  private learned: LearnedNode[] = [];
  private lastPressAt = 0;
  private lastSoundAt = clock.ms();
  private quietBefore = 0;
  private questions = 0;
  private probing = false;
  private askingCallback = false;
  private warm = 0;
  private lastSms = 0;

  constructor(ws: WebSocket, private sb: Switchboard) {
    this.relay = new Relay(ws, {
      onSetup: (s) => this.setup(s),
      onPartial: () => this.sound(),
      onSpeech: (t) => this.heard(t),
      onClose: () => { this.timers.clearAll(); if (this.sb.agents.get(this.errandId) === this) this.sb.agents.delete(this.errandId); },
    }, sb.d.log);
  }
  private get repo() { return this.sb.d.repo; }
  private get cfg() { return this.sb.d.cfg; }
  private use = (m: string, i: number, o: number) => this.sb.usage(this.errandId, this.user?.id ?? null)(m, i, o);

  private async setup(s: Setup) {
    const id = s.customParameters?.e ?? '';
    const e = this.sb.d.vault.verify(`agent:${id}`, s.customParameters?.sig ?? '') ? await this.repo.errand(id) : null;
    if (!e || isOver(e.status)) return void this.relay.end({ reason: 'over' });
    this.errandId = id;
    this.callSid = s.callSid;
    this.status = e.status;
    this.rt = e.runtime;
    this.brief = await this.repo.brief(e.briefId);
    this.user = await this.repo.user(e.userId);
    this.legId = (await this.repo.leg(s.callSid))?.id
      ?? (await this.repo.addLeg({ errandId: id, role: 'target', callSid: s.callSid, from: this.cfg.MAIN_NUMBER, to: this.brief.target, direction: 'outbound', status: 'in-progress' })).id;
    this.learned = await this.repo.learnedMenus(this.brief.target, this.brief.intent);
    this.sb.agents.set(id, this);

    if (this.status === 'dialing') { this.timers.set('quiet', TIMING.dialSilence, () => this.run(this.startHold('unknown'))); return; }
    // Everything below is a resume: the socket dropped, or this process restarted mid-call.
    await this.event('Listening again');
    if (this.status === 'on_hold') this.armHold();
    if (this.status === 'in_menu') this.timers.set('quiet', TIMING.menuSilence, () => this.run(this.startHold('unknown')));
    if (this.status === 'human_detected') this.run(this.ringUser());
    if (this.status === 'bridging') { if (this.rt.userInRoom) this.handOver(); else this.keepWarm(); }
  }

  /** Timers and callbacks start work nobody awaits. Errors must land in the log, not kill the process. */
  private run(p: Promise<unknown>) { this.sb.background(p); }
  private event = (t: string) => this.repo.line(this.errandId, 'event', t);
  private async remember(p: Partial<Runtime>) { Object.assign(this.rt, p); await this.repo.patchRuntime(this.errandId, p); }
  private async move(to: Parameters<typeof this.repo.move>[1]) { this.status = (await this.repo.move(this.errandId, to)).status; }
  private async say(text: string, interruptible = true) {
    this.relay.say(text, { interruptible });
    await this.repo.line(this.errandId, 'agent', text);
  }
  stop() { this.timers.clearAll(); this.status = 'completed'; }

  private sound() {
    const gap = clock.ms() - this.lastSoundAt;
    if (gap > 1_000) this.quietBefore = gap / 1000;
    this.lastSoundAt = clock.ms();
    if (this.menu) this.waitForMenuEnd();
    if (this.timers.has('quiet')) this.timers.set('quiet', TIMING.menuSilence, () => this.run(this.startHold('unknown')));
  }

  private async heard(text: string) {
    this.sound();
    if (!this.errandId || isOver(this.status)) return;
    await this.repo.line(this.errandId, 'line', text);
    if (this.status === 'human_detected' || this.status === 'bridging') return this.representative(text);

    if (this.brief.targetLabel === UNNAMED) {
      const name = businessName(text);
      if (name) { this.brief.targetLabel = name; await this.repo.nameTarget(this.brief.id, name); }
    }

    const before = this.rt.heard ?? [];
    let h = listen(text, { onHold: this.status === 'on_hold', heardBefore: before, probing: this.probing, quietFor: this.quietBefore });
    if (h.kind === 'maybe_human' || (h.kind === 'announcement' && h.human >= 0.2)) h = await this.secondOpinion(text, h, before);
    if (isOver(this.status)) return;
    await this.remember({ heard: [...before, text].slice(-40) });

    if (this.probing && h.kind === 'maybe_human') h = { ...h, kind: 'human', confidence: 0.85 };
    switch (h.kind) {
      case 'menu': return this.menuHeard(text, h);
      case 'human': return this.person(text, h.confidence);
      case 'maybe_human': return this.probe();
      case 'spoken_question': return this.answerMachine();
      case 'asks_identifier': return this.machineWantsIdentifier(text, h.field ?? '');
      case 'asks_secret': return this.machineWantsSecret(h.field ?? 'personal details');
      case 'voicemail': return this.sb.finish(this.errandId, 'voicemail', 'Only voicemail answered. No message was left.');
      case 'closed': return this.sb.finish(this.errandId, 'closed', `${this.brief.targetLabel} said they are closed right now.`);
      default: return this.announcement(text, h);
    }
  }

  private async secondOpinion(text: string, h: Heard, recent: string[]): Promise<Heard> {
    const m = await this.sb.d.brain.classify(text, { onHold: this.status === 'on_hold', recent }, this.use);
    if (!m) return h;
    if (m.kind === 'human') return m.confidence >= 0.8 ? { ...h, kind: 'human', confidence: m.confidence } : { ...h, kind: 'maybe_human' };
    return m.confidence >= 0.6 ? { ...h, kind: m.kind, confidence: m.confidence } : h;
  }

  /* ---------- menus ---------- */

  private async menuHeard(text: string, h: Heard) {
    // The tail of the menu we just answered is still coming through speech recognition.
    if (clock.ms() - this.lastPressAt < 1_200 || (!this.menu && this.isTail(h.options))) return;
    this.probing = false;
    if (this.status !== 'in_menu') { await this.move('in_menu'); await this.repo.closeHold(this.legId); }
    this.menu ??= { text: '', options: [] };
    this.menu.text = `${this.menu.text} ${text}`.trim();
    for (const o of h.options) if (!this.menu.options.some((x) => x.digit === o.digit)) this.menu.options.push(o);
    this.timers.clear('quiet');
    if (recall(this.menu.text, this.learned, this.triedOn(this.menu.text))) return this.decide();
    this.waitForMenuEnd();
  }

  /**
   * We press as soon as the right option is clear, and some systems go on reading the menu out.
   * Those late options are not a new menu, and answering them could throw us out of the queue.
   */
  private isTail(options: MenuOption[]) {
    if (clock.ms() - this.lastPressAt > 15_000) return false;
    const last = this.rt.steps?.at(-1);
    const known = this.learned.find((n) => last && n.digit === last.digit && n.label === last.label);
    const [, after = ''] = known ? plain(known.transcript).split(plain(known.label)) : [];
    return options.every((o) => LEADS_NOWHERE.test(o.label) || (after !== '' && after.includes(plain(o.label))));
  }

  private waitForMenuEnd() {
    const menu = this.menu!;
    const sure = (chooseByRules(menu.options, this.brief, this.triedOn(menu.text))?.confidence ?? 0) >= SURE;
    this.timers.set('menu', sure ? TIMING.menuSettle : TIMING.menuSettleUnsure, () => this.run(this.decide()));
  }

  private triedOn(menuText: string): Set<string> {
    return new Set((this.rt.steps ?? []).filter((s) => similar(s.menu, menuText) > 0.7).map((s) => s.digit));
  }

  private async decide() {
    const menu = this.menu;
    if (!menu || this.status !== 'in_menu') return;
    this.menu = null;
    this.timers.clear('menu');
    const heardAt = this.lastSoundAt;
    const steps = this.rt.steps ?? [];
    const tried = this.triedOn(menu.text);
    if (steps.length >= MAX_MENU_STEPS) return this.giveUpOnMenu('The menu kept leading back to itself.');

    const rules = chooseByRules(menu.options, this.brief, tried);
    let choice: Choice | null = recall(menu.text, this.learned, tried);
    if (!choice && rules && rules.confidence >= SURE) choice = rules;
    if (!choice) {
      const m = await this.sb.d.brain.chooseOption(menu.text, menu.options, [...tried], this.brief, this.use);
      if (m) choice = { digit: m.digit, label: menu.options.find((o) => o.digit === m.digit)!.label, confidence: m.confidence, by: 'model' };
    }
    choice ??= rules ?? chooseFallback(menu.options, tried);
    if (!choice) return this.giveUpOnMenu('Every option in the menu led nowhere.');
    if ((this.status as Status) !== 'in_menu') return;

    this.relay.digits(choice.digit);
    this.lastPressAt = clock.ms();
    await this.repo.metric(this.errandId, 'menu_to_digit_ms', clock.ms() - heardAt);
    await this.repo.addMenuNode({ errandId: this.errandId, target: this.brief.target, intent: this.brief.intent, transcript: menu.text, options: menu.options, choice, callSid: this.callSid });
    await this.remember({ steps: [...steps, { menu: menu.text, digit: choice.digit, label: choice.label }] });
    await this.event(`Pressed ${choice.digit} for ${choice.label}`);
    this.timers.set('quiet', TIMING.menuSilence, () => this.run(this.startHold('unknown')));
  }

  private giveUpOnMenu = (why: string) => this.sb.finish(this.errandId, 'menu_failed', why);

  private async answerMachine() {
    if (this.status === 'on_hold') return;
    if (this.status === 'dialing') await this.move('in_menu');
    if (this.questions >= 4) return this.giveUpOnMenu('Their voice system never offered a person.');
    const words = spokenAnswer(this.brief, this.questions++);
    await this.say(words);
    await this.event(`Answered their voice system: "${words}"`);
    this.timers.set('quiet', TIMING.menuSilence, () => this.run(this.startHold('unknown')));
  }

  private findIdentifier(asked: string): Identifier | null {
    const want = plain(asked).split(' ').filter((w) => !['number', 'id', 'code', 'the', 'your'].includes(w));
    const known = this.brief.identifiers;
    return known.find((i) => want.some((w) => plain(i.label).split(' ').includes(w)))
      ?? (want.length === 0 && known.length === 1 ? known[0]! : null);
  }

  private async machineWantsIdentifier(text: string, field: string) {
    if (this.status === 'dialing') await this.move('in_menu');
    const id = this.findIdentifier(field);
    if (id) {
      if (/^\d+$/.test(id.value)) this.relay.digits(`${id.value}#`); else await this.say(sayCode(id.value));
      await this.event(`Gave their system the ${id.label} from your brief`);
      await this.repo.audit('agent', 'identifier.share', 'errand', this.errandId, { label: id.label });
      this.lastPressAt = clock.ms();
      this.timers.set('quiet', TIMING.menuSilence, () => this.run(this.startHold('unknown')));
      return;
    }
    // Most systems fall through to a person when nothing is entered. Try that before bothering the user.
    if (this.questions++ < 2) {
      await this.event(`Their system asked for a ${field}, which is not in your brief. Waiting for it to move on.`);
      this.timers.set('quiet', TIMING.menuSilence, () => this.run(this.startHold('unknown')));
      return;
    }
    return this.machineWantsSecret(field);
  }

  /** Only the account holder can continue, so the account holder is brought in, to the machine. */
  private async machineWantsSecret(field: string) {
    if (this.status === 'dialing') await this.move('in_menu');
    await this.repo.closeHold(this.legId);
    await this.event(`Their system asked for your ${field}. Only you should give that.`);
    await this.remember({ handoffReason: 'authentication', secretAsked: field, handoffId: await this.repo.addHandoff(this.errandId, `Automated request for ${field}`, 1) });
    this.timers.clearAll();
    await this.ringUser();
  }

  /* ---------- hold ---------- */

  private async announcement(text: string, h: Heard) {
    this.probing = false;
    this.timers.clear('probe');
    const held = /\b(please hold|hold the line|continue to hold|remain on|next available|important to us|in the order|connecting you|all (?:of )?our|thank you for (?:holding|waiting|your patience))\b/i.test(text);
    if (this.menu) {
      const sure = (chooseByRules(this.menu.options, this.brief, this.triedOn(this.menu.text))?.confidence ?? 0) >= SURE;
      // Told to hold, with no option worth pressing: holding is the way to a person.
      if (held && !sure) { this.timers.clear('menu'); return this.startHold('announcement'); }
      this.menu.text += ` ${text}`;
      return;
    }
    if (this.status === 'on_hold') return this.noteHold(h.kind === 'survey' ? 'survey' : 'announcement', h.human);
    if (held) return this.startHold('announcement');
    if (this.status === 'dialing') await this.move('in_menu');
    this.timers.set('quiet', TIMING.menuSilence, () => this.run(this.startHold('unknown')));
  }

  private async startHold(kind: HoldKind) {
    if (this.status !== 'dialing' && this.status !== 'in_menu') return;
    this.menu = null;
    this.timers.clear('quiet');
    await this.move('on_hold');
    if (!this.rt.holdStartedAt) await this.remember({ holdStartedAt: clock.now().toISOString() });
    await this.repo.openHold(this.legId, kind, 0);
    await this.event('On hold');
    this.armHold();
  }

  private armHold() {
    const held = this.sb.heldFor({ runtime: this.rt } as any) * 1000;
    this.timers.set('limit', Math.max(1_000, this.cfg.MAX_HOLD_MINUTES * 60_000 - held), () => this.run(this.holdTooLong()));
    this.lastSms ||= clock.ms();
    this.timers.set('sms', TIMING.holdSms, () => this.run(this.holdUpdate()));
  }

  private async noteHold(kind: HoldKind, human: number) {
    await this.repo.openHold(this.legId, kind, human);
    this.timers.set('tape', 2_500, () => { if (this.status === 'on_hold') this.run(this.repo.openHold(this.legId, 'unknown', 0)); });
  }
  /** From the audio fork, when it is enabled: what the hold actually sounds like. */
  async holdSounds(kind: 'music' | 'silence') { if (this.status === 'on_hold' && !this.timers.has('tape')) await this.repo.openHold(this.legId, kind, 0); }

  private async holdUpdate() {
    if (this.status !== 'on_hold') return;
    const e = await this.repo.errand(this.errandId);
    if (e) this.sb.text(e, `Still on hold with ${this.brief.targetLabel}, ${minutes(this.sb.heldFor(e))} so far. I'll ring you when a person picks up.`);
    this.timers.set('sms', TIMING.holdSms, () => this.run(this.holdUpdate()));
  }

  private holdTooLong = () => this.sb.finish(this.errandId, 'hold_limit',
    `Nobody answered within ${this.cfg.MAX_HOLD_MINUTES} minutes, so I hung up rather than keep spending. Early mornings and midweek are usually quieter.`);

  /* ---------- a person ---------- */

  /** Unsure is not good enough to ring someone. A recording cannot answer a question, so ask one. */
  private async probe() {
    if (this.probing) return;
    this.probing = true;
    if (this.status === 'dialing') await this.move('in_menu');
    await this.say('Hello, this is an automated assistant calling for a customer. Is there someone on the line?');
    this.timers.set('probe', TIMING.probeWait + this.relay.busyFor, () => {
      this.probing = false;
      if (this.status === 'in_menu') this.run(this.startHold('unknown'));
    });
  }

  private async person(text: string, confidence: number) {
    const alreadyDisclosed = this.probing;
    this.probing = false;
    this.menu = null;
    this.timers.clearAll();
    await this.move('human_detected');
    await this.repo.closeHold(this.legId);
    await this.repo.markMenusWorked(this.callSid);
    await this.remember({ handoffReason: 'human', handoffId: await this.repo.addHandoff(this.errandId, text, confidence) });
    await this.event(`A person answered (${Math.round(confidence * 100)}% sure)`);

    // Ring the user while we are still introducing ourselves. This overlap is what keeps the wait short.
    const detected = clock.ms();
    // Quoting a broken promise takes longer to say, so ring later: picking up to silence is worse than picking up on time.
    const line = (await this.repo.brief(this.brief.id)).handoffLine;
    const late = line && speechMs(line) > 10_000 && !REP.refusesAssistants.test(text) ? speechMs(line) - 3_000 : 0;
    if (late) this.timers.set('ring', late, () => { if (this.status === 'human_detected') this.run(this.ringUser()); });
    const ringing = late ? Promise.resolve() : this.ringUser().then(() => this.repo.metric(this.errandId, 'human_to_bridge_ms', clock.ms() - detected));
    if (REP.refusesAssistants.test(text)) { await ringing; return this.representative(text); }
    await this.introduce(alreadyDisclosed);
    await ringing;
    if (secretIn(text) || REP.transfers.test(text) || REP.wrongDepartment.test(text)) await this.representative(text);
  }

  private async introduce(alreadyDisclosed: boolean) {
    const line = (await this.repo.brief(this.brief.id)).handoffLine ?? plainHandoffLine(this.brief);
    this.brief.handoffLine = line;
    const records = mayRecord(this.cfg, this.brief.target, this.rt.recordingRefused);
    await this.say([
      alreadyDisclosed ? 'Thank you.' : 'Hello, I am an automated assistant calling on behalf of a customer, who will join in a moment.',
      records ? 'This call is recorded.' : '', line, 'Please stay on the line.',
    ].filter(Boolean).join(' '), false);
    await this.remember({ disclosed: true });
    // Not one of our named timers: the user joining clears those, and the recording must still start.
    if (records) this.run(clock.sleep(this.relay.busyFor).then(() => this.sb.startRecording(this.errandId)));
    this.keepWarm();
  }

  private async ringUser() {
    try { await this.sb.callUser(this.errandId); this.status = 'bridging'; }
    catch (err) {
      this.sb.d.log.error({ err }, 'could not ring the user');
      if (this.status === 'human_detected' || this.status === 'bridging') await this.userUnavailable();
    }
  }

  private keepWarm() {
    if (this.rt.handoffReason === 'authentication') return;
    this.timers.set('warm', TIMING.keepRepWarm + this.relay.busyFor, () => {
      if (this.status !== 'bridging' || this.askingCallback) return;
      this.run(this.say(KEEP_WARM[this.warm++ % KEEP_WARM.length]!));
      this.keepWarm();
    });
  }

  private async representative(text: string) {
    if (this.relay.ended || this.rt.handoffReason === 'authentication') return;
    const h = listen(text, { onHold: true, heardBefore: this.rt.heard ?? [], probing: false, quietFor: 0 });
    if (REP.refusesAssistants.test(text)) {
      if (this.brief.target !== this.cfg.MOCK_NUMBER) await this.repo.block(this.brief.target, 'Asked not to be called by assistants');
      await this.repo.audit('agent', 'blocklist.add', 'number', this.brief.target, { text });
      return this.goodbye('I understand, and I am sorry to have troubled you. I will not call again. Goodbye.', 'refused_by_business', `${this.brief.targetLabel} asked not to be called by assistants. I will not call them again.`);
    }
    if (REP.refusesRecording.test(text)) { await this.sb.refuseRecording(this.errandId); this.rt.recordingRefused = true; await this.say('Of course. The recording is off.'); return this.keepWarm(); }
    if (this.askingCallback) return this.takeCallback(text);
    if (h.recorded || h.kind === 'menu' || h.kind === 'survey') return this.backToHold('That was a recording, not a person. Still waiting.');
    if (REP.transfers.test(text)) { await this.say('Thank you.'); return this.backToHold('They are transferring the call. Waiting for the next person.'); }

    const reply = await this.replyTo(text);
    if (reply) await this.say(reply);
    this.keepWarm();
  }

  private async replyTo(text: string): Promise<string | null> {
    const secret = secretIn(text);
    if (secret) {
      await this.event(`They asked for your ${secret}. I left that to you.`);
      return `The account holder will give you their ${secret} themselves. They are joining now.`;
    }
    if (REP.wrongDepartment.test(text)) {
      await this.remember({ wrongDepartment: true });
      return 'Thank you for telling me. The customer is joining now. Could you tell them which number they should call?';
    }
    if (REP.asksIfRobot.test(text)) return 'Yes, I am an automated assistant. The customer is a real person, and they are joining now.';
    const asked = identifierAsked(text);
    if (asked && !/\bname\b/.test(asked)) {
      const id = this.findIdentifier(asked);
      if (id) { await this.repo.audit('agent', 'identifier.share', 'errand', this.errandId, { label: id.label }); return `The ${id.label} is ${sayCode(id.value)}.`; }
      return 'The customer will give you that when they join, in just a moment.';
    }
    if (REP.asksWhy.test(text)) return this.brief.handoffLine ?? plainHandoffLine(this.brief);
    if (REP.asksWho.test(text)) return this.user.name ? `The customer's name is ${this.user.name}. They are joining now.` : 'The customer will introduce themselves in just a moment.';
    if (!text.includes('?') && (REP.waiting.test(text) || plain(text).split(' ').length < 8)) return null;
    const m = await this.sb.d.brain.replyToRep(text, this.brief, this.use);
    if (m && safeToSay(m, this.brief)) return m;
    return text.includes('?') ? 'The customer will answer that when they join, in just a moment.' : null;
  }

  private async backToHold(why: string) {
    if (!(await this.sb.cancelUserCall(this.errandId))) return; // the user is already in the room: carry on and join them
    this.timers.clearAll();
    await this.move('on_hold');
    await this.sb.pauseRecording(this.errandId);
    await this.repo.openHold(this.legId, 'unknown', 0);
    await this.event(why);
    this.armHold();
  }

  /** The user is in the room. One last sentence, then this leg follows them in. */
  handOver() {
    if (this.relay.ended) return;
    this.timers.clearAll();
    this.run((async () => {
      if (this.rt.handoffReason !== 'authentication') await this.say('They are on the line now. Go ahead, please.', false);
      await this.relay.end({ reason: 'bridge' });
    })());
  }

  async userUnavailable() {
    if (isOver(this.status)) return;
    this.timers.clearAll();
    if (this.rt.handoffReason === 'authentication') return this.goodbye('', 'authentication_required', `${this.brief.targetLabel} asked for your ${this.rt.secretAsked}, and I could not reach you to give it.`);
    if (this.status === 'bridging') await this.move('human_detected');
    this.askingCallback = true;
    await this.say('I am sorry, the customer cannot get to the phone just now. Is there a direct number, or a reference, they should use when they call back?');
    this.timers.set('callback', TIMING.callbackWait + this.relay.busyFor, () => this.run(this.takeCallback('')));
  }

  private async takeCallback(text: string) {
    this.timers.clear('callback');
    const number = text ? findPhone(text, this.cfg.DEFAULT_COUNTRY) : null;
    const reference = text ? findReference([text]) : null;
    if (number && this.rt.handoffId) await this.repo.patchHandoff(this.rt.handoffId, { callback_number_taken: number });
    if (reference) await this.repo.setReference(this.errandId, reference);
    if (text && !number && !reference && /\b(one moment|just a|let me|hold on|sure)\b/i.test(text)) { this.timers.set('callback', TIMING.callbackWait, () => this.run(this.takeCallback(''))); return; }
    return this.goodbye('Thank you, I will pass that on. Goodbye.', 'user_unavailable', number ? `They answered but you did not. Call back on ${showPhone(number)}.` : 'They answered, but your phone did not.');
  }

  private async goodbye(words: string, outcome: Outcome, note: string) {
    if (words) await this.say(words, false);
    this.timers.clearAll();
    this.status = 'completed';
    await this.sb.cancelUserCall(this.errandId);
    await this.sb.finish(this.errandId, outcome, note, { agentIsSpeaking: true });
    this.run(this.relay.end({ reason: 'goodbye' }));
  }
}
