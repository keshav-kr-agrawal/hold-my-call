import type { Config } from '../config.js';
import { TIMING } from '../config.js';
import { clock } from '../clock.js';
import type { Vault } from '../crypto.js';
import type { Repo } from '../db/repo.js';
import type { Telephony } from '../telephony/types.js';
import { Brain, safeToSay } from '../brain/llm.js';
import { findReference } from '../brain/listen.js';
import { mayCall, mayRecord, type Verdict } from '../domain/policy.js';
import { OUTCOME_TEXT, isOver } from '../domain/state.js';
import { RATES, billedMinutes, llmRate, outboundRate } from '../domain/money.js';
import { showPhone } from '../domain/phone.js';
import { plainHandoffLine, minutes } from '../domain/words.js';
import { el, relay, room, twiml } from '../telephony/twiml.js';
import type { Brief, Errand, Outcome } from '../domain/types.js';
import type { AgentSession } from './agent.js';

export type Log = { info: Function; warn: Function; error: Function };
export interface Deps { cfg: Config; repo: Repo; phone: Telephony; brain: Brain; vault: Vault; log: Log }
type Form = Record<string, string>;

/**
 * Owns the life of an errand from "confirmed" to "report written". Sockets come and go;
 * this and the database are what know where an errand stands.
 */
export class Switchboard {
  readonly agents = new Map<string, AgentSession>();
  private work = new Set<Promise<unknown>>();
  constructor(readonly d: Deps) {}

  private url = (path: string) => `${this.d.cfg.PUBLIC_URL}${path}`;
  readonly socket = (path: string) => `${this.d.cfg.PUBLIC_URL.replace(/^http/, 'ws')}${path}`;
  reportUrl = (e: Errand) => this.url(`/r/${e.token}`);
  /** Runs something nobody should wait for, without losing its errors. */
  background(p: Promise<unknown>) {
    const w: Promise<unknown> = p.catch((err) => this.d.log.error({ err }, 'background work failed')).finally(() => this.work.delete(w));
    this.work.add(w);
  }
  async settle() { while (this.work.size) await Promise.all([...this.work]); }

  usage = (errandId: string | null, userId: string | null) => (model: string, tokensIn: number, tokensOut: number) => {
    const r = llmRate(model);
    this.background(this.d.repo.charge({ errandId, userId, kind: 'llm', units: 1, unitPrice: tokensIn * r.in + tokensOut * r.out }));
  };

  /* ---------- starting ---------- */

  async check(userId: string, target: string): Promise<Verdict> {
    const { repo, cfg } = this.d;
    const user = await repo.user(userId);
    const day = new Date(clock.ms() - 86_400_000);
    const open = await repo.openErrands();
    return mayCall(cfg, {
      target, now: clock.now(), blockedReason: await repo.blocked(target), userBlocked: !!user.blockedAt,
      userActive: open.filter((e) => e.userId === userId).length, totalActive: open.length,
      userSpentCents: await repo.spentSince(day, userId), userCapCents: user.spendCapPerDay ?? cfg.USER_DAILY_CAP_CENTS,
      totalSpentCents: await repo.spentSince(day),
    });
  }

  /** Records the errand, then dials if the rules allow it. A refusal still leaves a report behind. */
  async submit(brief: Brief, actor: 'user' | 'operator'): Promise<{ errand: Errand; verdict: Verdict }> {
    const { repo } = this.d;
    const verdict = await this.check(brief.userId, brief.target);
    const errand = await repo.createErrand(brief);
    await repo.audit(actor, 'errand.create', 'errand', errand.id, { target: brief.target, intent: brief.intent });
    if (!verdict.ok) { await this.finish(errand.id, verdict.outcome, verdict.say); return { errand: (await repo.errand(errand.id))!, verdict }; }
    if (!brief.handoffLine) {
      this.background(this.d.brain.handoffLine(brief, this.usage(errand.id, brief.userId)).then((line) =>
        repo.setHandoffLine(brief.id, line && safeToSay(line, brief) ? line : plainHandoffLine(brief))));
    }
    await this.dial(errand.id);
    return { errand, verdict };
  }

  async dial(errandId: string): Promise<void> {
    const { repo, phone, cfg } = this.d;
    const errand = await repo.move(errandId, 'dialing');
    const brief = await repo.brief(errand.briefId);
    await repo.countAttempt(errandId);
    await repo.patchRuntime(errandId, { heard: [], steps: [], disclosed: false });
    try {
      const { sid } = await phone.placeCall({
        to: brief.target, from: cfg.MAIN_NUMBER,
        url: this.url(`/twilio/agent?e=${errandId}`),
        statusCallback: this.url(`/twilio/status/target?e=${errandId}`),
        maxSeconds: (cfg.MAX_HOLD_MINUTES + 30) * 60,
      });
      await repo.addLeg({ errandId, role: 'target', callSid: sid, from: cfg.MAIN_NUMBER, to: brief.target, direction: 'outbound' });
      await repo.patchRuntime(errandId, { targetCallSid: sid });
      await repo.line(errandId, 'event', `Dialling ${brief.targetLabel}`);
      await repo.audit('agent', 'call.place', 'errand', errandId, { sid, role: 'target' });
    } catch (err) {
      this.d.log.error({ err }, 'could not place the call');
      await this.finish(errandId, 'error', 'The phone network refused the call.');
    }
  }

  /* ---------- TwiML for the agent's leg ---------- */

  async agentTwiml(errandId: string): Promise<string> {
    const e = await this.d.repo.errand(errandId);
    if (!e || isOver(e.status)) return twiml(el('Hangup'));
    const brief = await this.d.repo.brief(e.briefId);
    const { cfg, vault } = this.d;
    return twiml(
      ...(cfg.HOLD_AUDIO ? [el('Start', {}, el('Stream', { name: 'hold', url: this.socket('/ws/audio'), track: 'inbound_track' }, el('Parameter', { name: 'e', value: errandId }), el('Parameter', { name: 'sig', value: vault.sign(`audio:${errandId}`) })))] : []),
      relay({
        socket: this.socket('/ws/agent'), action: this.url(`/twilio/agent-done?e=${errandId}`),
        params: { e: errandId, sig: vault.sign(`agent:${errandId}`) },
        partials: true, speechTimeout: 600,
        hints: ['press one', 'press two', 'press zero', 'main menu', 'representative', 'reference number', brief.targetLabel],
        voiceProvider: cfg.AGENT_VOICE_PROVIDER, voice: cfg.AGENT_VOICE,
      }));
  }

  /** Twilio asks what to do after the relay session on the agent's leg ends. This is the bridge. */
  async agentDone(errandId: string, body: Form): Promise<string> {
    const { repo } = this.d;
    const leg = await repo.leg(body.CallSid ?? '');
    await repo.charge({ errandId, legId: leg?.id, userId: (await repo.errand(errandId))?.userId, kind: 'relay', units: billedMinutes(Number(body.SessionDuration ?? 0)), unitPrice: RATES.relay });
    const e = await repo.errand(errandId);
    let reason = '';
    try { reason = JSON.parse(body.HandoffData ?? '{}').reason ?? ''; } catch { /* not ours */ }
    if (e && reason === 'bridge' && !isOver(e.status)) {
      await repo.move(errandId, 'connected');
      if (e.runtime.handoffId) await repo.patchHandoff(e.runtime.handoffId, { bridge_started_at: clock.now() });
      await repo.line(errandId, 'event', 'Both calls joined. The assistant has left the conversation.');
      return twiml(
        el('Start', {}, el('Transcription', {
          name: 'bridge', track: 'both_tracks', languageCode: 'en-US',
          statusCallbackUrl: this.url(`/twilio/transcript?e=${errandId}`),
        })),
        room({ name: errandId, label: 'target', statusCallback: this.url(`/twilio/room?e=${errandId}`) }));
    }
    // The session failed but the call is still up, for example after a long outage on our side: pick up where we were.
    if (e && !isOver(e.status) && !reason && body.CallStatus === 'in-progress') {
      await repo.line(errandId, 'event', 'Lost the line for a moment, listening again');
      return this.agentTwiml(errandId);
    }
    return twiml(el('Hangup'));
  }

  /* ---------- the user's leg ---------- */

  async callUser(errandId: string): Promise<void> {
    const { repo, phone, cfg } = this.d;
    const e = await repo.move(errandId, 'bridging');
    const user = await repo.user(e.userId);
    const { sid } = await phone.placeCall({
      to: user.phone, from: cfg.MAIN_NUMBER,
      url: this.url(`/twilio/user?e=${errandId}`),
      statusCallback: this.url(`/twilio/status/user?e=${errandId}`),
      amdCallback: this.url(`/twilio/amd?e=${errandId}`),
      ringSeconds: TIMING.userRing / 1000,
    });
    await repo.addLeg({ errandId, role: 'bridge', callSid: sid, from: cfg.MAIN_NUMBER, to: user.phone, direction: 'outbound' });
    await repo.patchRuntime(errandId, { userCallSid: sid, userInRoom: false });
    await repo.line(errandId, 'event', 'Ringing you');
  }

  async userTwiml(errandId: string): Promise<string> {
    const { repo, cfg } = this.d;
    const e = await repo.errand(errandId);
    if (!e || e.status !== 'bridging') return twiml(el('Say', { voice: cfg.SAY_VOICE }, 'Hold My Call here. The line just dropped, so there is nobody to connect you to. I will send you the details.'), el('Hangup'));
    const b = await repo.brief(e.briefId);
    const why = e.runtime.handoffReason === 'authentication'
      ? `${b.targetLabel} is asking for your ${e.runtime.secretAsked ?? 'personal details'}, which only you should give. Connecting you now.`
      : `A person just picked up at ${b.targetLabel}. Connecting you now.`;
    return twiml(el('Say', { voice: cfg.SAY_VOICE }, why), room({ name: errandId, label: 'user', statusCallback: this.url(`/twilio/room?e=${errandId}`) }));
  }

  /** The representative moved us on, or it was a recording. Stop ringing the user, unless they are already in. */
  async cancelUserCall(errandId: string): Promise<boolean> {
    const e = await this.d.repo.errand(errandId);
    if (!e || e.runtime.userInRoom) return false;
    const sid = e.runtime.userCallSid;
    await this.d.repo.patchRuntime(errandId, { userCallSid: undefined });
    await this.d.repo.db.query(`update errands set runtime = runtime - 'userCallSid' where id=$1`, [errandId]);
    if (sid) await this.d.phone.hangup(sid);
    return true;
  }

  async onAmd(errandId: string, body: Form) {
    const e = await this.d.repo.errand(errandId);
    const leg = await this.d.repo.leg(body.CallSid ?? '');
    await this.d.repo.charge({ errandId, legId: leg?.id, userId: e?.userId, kind: 'amd', units: 1, unitPrice: RATES.amd });
    if (!e || e.runtime.userInRoom || e.status !== 'bridging') return;
    if (/^(machine|fax)/.test(body.AnsweredBy ?? '')) {
      await this.d.repo.line(errandId, 'event', 'Your voicemail answered');
      await this.d.phone.hangup(body.CallSid!);
    }
  }

  async onRoom(errandId: string, body: Form) {
    const { repo } = this.d;
    const e = await repo.errand(errandId);
    if (!e || isOver(e.status)) return;
    if (body.StatusCallbackEvent === 'participant-join' && body.ParticipantLabel === 'user') {
      await repo.patchRuntime(errandId, { userInRoom: true });
      if (e.runtime.handoffId) {
        await repo.patchHandoff(e.runtime.handoffId, { user_answered: true });
        const h = (await repo.handoffs(errandId)).at(-1);
        if (h) await repo.metric(errandId, 'human_to_user_ms', clock.ms() - new Date(h.detected_at).getTime());
      }
      await repo.line(errandId, 'event', 'You picked up');
      this.agents.get(errandId)?.handOver();
    }
    if (body.StatusCallbackEvent === 'conference-end' && e.status === 'connected') await this.bridgeOver(e);
  }

  private async bridgeOver(e: Errand) {
    const now = (await this.d.repo.errand(e.id))!;
    if (now.runtime.handoffId) await this.d.repo.patchHandoff(now.runtime.handoffId, { bridge_ended_at: clock.now() });
    const outcome: Outcome = now.runtime.handoffReason === 'authentication' ? 'authentication_required' : now.runtime.wrongDepartment ? 'wrong_department' : 'connected';
    await this.finish(e.id, outcome, null);
  }

  /* ---------- call status ---------- */

  async onStatus(which: 'target' | 'user', errandId: string, body: Form) {
    const { repo, cfg } = this.d;
    const sid = body.CallSid ?? '';
    const status = body.CallStatus ?? '';
    if (status === 'in-progress') { await repo.legAnswered(sid); return; }
    if (!['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(status)) return;
    if (!(await repo.legEnded(sid, status))) return;
    const leg = await repo.leg(sid);
    const e = await repo.errand(errandId);
    if (!leg || !e) return;
    const mins = billedMinutes(Number(body.CallDuration ?? 0));
    await repo.charge({ errandId, legId: leg.id, userId: e.userId, kind: 'voice', units: mins, unitPrice: outboundRate(cfg, leg.to) });
    const h = (await repo.handoffs(errandId)).at(-1);
    if (h?.bridge_started_at) {
      const bridged = billedMinutes((clock.ms() - new Date(h.bridge_started_at).getTime()) / 1000);
      await repo.charge({ errandId, legId: leg.id, userId: e.userId, kind: 'conference', units: bridged, unitPrice: RATES.conference });
      if (which === 'target') await repo.charge({ errandId, legId: leg.id, userId: e.userId, kind: 'transcription', units: bridged, unitPrice: RATES.transcription });
    }
    if (isOver(e.status)) return;
    if (which === 'user') return this.userLegOver(e, sid);
    return this.targetLegOver(e, sid, status);
  }

  private async userLegOver(e: Errand, sid: string) {
    if (e.runtime.userCallSid !== sid) return; // one we cancelled ourselves
    if (e.status === 'connected') return this.bridgeOver(e);
    if (e.status !== 'bridging') return;
    await this.d.repo.patchRuntime(e.id, { userInRoom: false });
    await this.d.repo.line(e.id, 'event', 'You could not be reached');
    const agent = this.agents.get(e.id);
    if (agent) await agent.userUnavailable();
    else await this.finish(e.id, 'user_unavailable', null);
  }

  private async targetLegOver(e: Errand, sid: string, status: string) {
    if (e.runtime.targetCallSid !== sid) return;
    const { repo, cfg } = this.d;
    if (e.status === 'connected') return this.bridgeOver(e);
    if (e.status === 'dialing') return this.finish(e.id, 'no_answer', status === 'busy' ? 'The number was busy.' : 'The call was not answered.');
    if (e.status === 'human_detected' || e.status === 'bridging') return this.finish(e.id, 'line_dropped', 'They hung up before you could be joined.');
    if (e.attempts < cfg.MAX_ATTEMPTS) {
      const secs = this.heldFor(e);
      await repo.line(e.id, 'event', `The line dropped after ${minutes(secs)}. Calling back, using the same menu path.`);
      this.text(e, `The line dropped after ${minutes(secs)} on hold. I'm calling them back now, you don't need to do anything.`);
      return this.dial(e.id);
    }
    return this.finish(e.id, e.status === 'in_menu' ? 'no_human' : 'line_dropped', e.status === 'in_menu' ? 'Their system ended the call without offering a person.' : 'They ended the call while we were on hold.');
  }

  heldFor(e: Errand): number {
    return e.runtime.holdStartedAt ? (clock.ms() - new Date(e.runtime.holdStartedAt).getTime()) / 1000 : 0;
  }

  /* ---------- recording and transcript ---------- */

  /** Only ever called once the person on the line has been told. */
  async startRecording(errandId: string) {
    const { repo, phone, cfg } = this.d;
    const e = await repo.errand(errandId);
    const sid = e?.runtime.targetCallSid;
    if (!e || !sid || !['human_detected', 'bridging', 'connected'].includes(e.status)) return;
    const brief = await repo.brief(e.briefId);
    if (!mayRecord(cfg, brief.target, e.runtime.recordingRefused)) return;
    const already = (await repo.leg(sid))?.recordingSid;
    try {
      if (already) {
        if (e.runtime.recordingPaused) { await repo.patchRuntime(errandId, { recordingPaused: false }); await phone.pauseRecording(sid, already, false); }
        return;
      }
      const rec = await phone.startRecording(sid, this.url(`/twilio/recording?e=${errandId}`));
      await repo.setRecording(sid, rec.sid, null);
      await repo.audit('agent', 'recording.start', 'errand', errandId, rec);
    } catch (err) { this.d.log.warn({ err }, 'recording did not start'); }
  }
  async pauseRecording(errandId: string) {
    const e = (await this.d.repo.errand(errandId))!;
    const leg = await this.d.repo.leg(e.runtime.targetCallSid ?? '');
    if (!leg?.recordingSid || e.runtime.recordingRefused) return;
    await this.d.repo.patchRuntime(errandId, { recordingPaused: true });
    await this.d.phone.pauseRecording(leg.callSid, leg.recordingSid, true).catch((err) => this.d.log.warn({ err }, 'recording did not pause'));
  }
  async refuseRecording(errandId: string) {
    const { repo, phone } = this.d;
    await repo.patchRuntime(errandId, { recordingRefused: true });
    const e = (await repo.errand(errandId))!;
    const leg = await repo.leg(e.runtime.targetCallSid ?? '');
    if (leg?.recordingSid) await phone.stopRecording(leg.callSid, leg.recordingSid).catch((err) => this.d.log.warn({ err }, 'recording did not stop'));
    await repo.line(errandId, 'event', 'They asked not to be recorded. Recording is off.');
    await repo.audit('agent', 'recording.refused', 'errand', errandId);
  }
  async onRecording(errandId: string, body: Form) {
    const { repo } = this.d;
    const e = await repo.errand(errandId);
    const leg = await repo.leg(body.CallSid ?? '');
    if (!e || !leg || !body.RecordingSid) return;
    await repo.setRecording(leg.callSid, body.RecordingSid, `/r/${e.token}/recording`);
    await repo.charge({ errandId, legId: leg.id, userId: e.userId, kind: 'recording', units: billedMinutes(Number(body.RecordingDuration ?? 0)), unitPrice: RATES.recording });
    if (isOver(e.status)) await this.writeReport(errandId, false);
  }
  async onTranscript(errandId: string, body: Form) {
    if (body.TranscriptionEvent !== 'transcription-content') return;
    let said = '';
    try { said = JSON.parse(body.TranscriptionData ?? '{}').transcript ?? ''; } catch { return; }
    if (!said.trim()) return;
    // On the target's leg, inbound audio is the business and outbound audio is what we play them: the user.
    await this.d.repo.line(errandId, body.Track === 'outbound_track' ? 'user' : 'line', said.trim());
  }

  /* ---------- ending ---------- */

  async finish(errandId: string, outcome: Outcome, note: string | null, opts: { agentIsSpeaking?: boolean } = {}): Promise<void> {
    const { repo, phone } = this.d;
    const e = await repo.close(errandId, outcome, note);
    if (!e) return;
    await repo.line(errandId, 'event', note ?? OUTCOME_TEXT[outcome]);
    await repo.audit('agent', `errand.${e.status}`, 'errand', errandId, { outcome });
    for (const leg of await repo.legs(errandId)) {
      await repo.closeHold(leg.id);
      if (leg.role === 'user' || leg.endedAt) continue; // the intake call belongs to the caller
      if (leg.role === 'target' && opts.agentIsSpeaking) continue;
      this.background(phone.hangup(leg.callSid));
    }
    if (!opts.agentIsSpeaking) this.agents.get(errandId)?.stop();
    if (outcome === 'connected' || e.runtime.handoffId) for (const leg of await repo.legs(errandId)) if (leg.role === 'target') await repo.markMenusWorked(leg.callSid);
    await this.writeReport(errandId, false);
    if (e.startedAt) {
      this.text(e, `${OUTCOME_TEXT[outcome]}. Your report: ${this.reportUrl(e)}`);
      // The last few words of a call reach us after it ends. Write the full report once they have.
      this.background(clock.sleep(6_000).then(() => this.writeReport(errandId, true)));
    }
  }

  async kill(errandId: string, actor: 'user' | 'operator') {
    await this.d.repo.audit(actor, 'errand.kill', 'errand', errandId);
    await this.finish(errandId, 'abandoned', actor === 'user' ? 'You stopped this call.' : 'The operator stopped this call.');
  }

  text(e: Errand, body: string) {
    if (!this.d.cfg.SMS) return;
    this.background((async () => {
      const user = await this.d.repo.user(e.userId);
      const r = await this.d.phone.sendSms(user.phone, body);
      if (r.sent) await this.d.repo.charge({ errandId: e.id, userId: e.userId, kind: 'sms', units: 1, unitPrice: RATES.sms });
      else this.d.log.warn({ reason: r.reason }, 'text message not sent');
    })());
  }

  private reports = new Map<string, Promise<void>>();
  /** One at a time per errand: the recording, the last words and the ending all arrive together, and each rewrites the report. */
  writeReport(errandId: string, withModel: boolean): Promise<void> {
    const mine = (this.reports.get(errandId) ?? Promise.resolve()).catch(() => {}).then(() => this.composeReport(errandId, withModel));
    this.reports.set(errandId, mine);
    const forget = () => { if (this.reports.get(errandId) === mine) this.reports.delete(errandId); };
    mine.then(forget, forget);
    return mine;
  }

  private async composeReport(errandId: string, withModel: boolean) {
    const { repo, brain } = this.d;
    const e = (await repo.errand(errandId))!;
    const brief = await repo.brief(e.briefId);
    const lines = await repo.transcript(errandId);
    const handoff = (await repo.handoffs(errandId)).at(-1);
    const from = handoff ? new Date(handoff.detected_at).getTime() : Infinity;
    const afterHuman = lines.filter((l) => new Date(l.at).getTime() >= from - 1000);
    const holds = await repo.holds(errandId);
    const holdSeconds = holds.reduce((s, h) => s + (new Date(h.ended_at ?? e.endedAt ?? clock.now()).getTime() - new Date(h.started_at).getTime()) / 1000, 0);
    const path = (await repo.menuNodes(errandId)).map((n) => ({ at: n.captured_at, digit: n.chosen_digit, label: n.chosen_label, confidence: n.confidence, by: n.chosen_by }));

    let reference = e.reference ?? findReference(afterHuman.filter((l) => l.speaker === 'line').map((l) => l.text));
    let outcome = e.outcome!;
    let summary = this.plainSummary(brief, e, holdSeconds, handoff?.callback_number_taken ?? null, reference);
    if (withModel && e.status === 'completed' && afterHuman.some((l) => l.speaker === 'line')) {
      const r = await brain.report({
        brief: { errand: brief.need, business: brief.targetLabel, wanted: brief.preferredOutcome, must_not: brief.forbidden },
        outcome, transcript: afterHuman.map((l) => `${l.speaker.toUpperCase()}: ${l.text}`).join('\n').slice(0, 60_000),
      }, this.usage(errandId, e.userId));
      if (r) {
        summary = r.summary;
        // A reference is evidence. Keep a model's version only if those characters were really said.
        const heard = afterHuman.filter((l) => l.speaker === 'line').map((l) => l.text).join(' ').replace(/[^a-z0-9]/gi, '').toUpperCase();
        const ref = r.reference_number?.replace(/[^a-z0-9]/gi, '').toUpperCase();
        if (!reference && ref && heard.includes(ref)) reference = ref;
        if (outcome === 'connected' && r.outcome === 'wrong_department') { outcome = r.outcome; await repo.reviseOutcome(errandId, outcome); }
      }
    }
    if (reference && reference !== e.reference) await repo.setReference(errandId, reference);
    const recording = (await repo.legs(errandId)).find((l) => l.recordingUrl)?.recordingUrl ?? null;
    await repo.saveReport({ errandId, summary, menuPath: path, holdSeconds, outcome, reference, recordingUrl: recording, transcriptUrl: `/r/${e.token}/transcript.txt` });
  }

  private plainSummary(b: Brief, e: Errand, hold: number, callback: string | null, reference: string | null): string {
    const waited = hold >= 5 ? ` I waited ${minutes(hold)} on hold.` : '';
    const ref = reference ? ` They gave the reference ${reference}.` : '';
    switch (e.outcome) {
      case 'connected': return `I reached a person at ${b.targetLabel} and joined you to them.${waited}${ref}`;
      case 'wrong_department': return `I reached a person at ${b.targetLabel} and joined you to them, but they said it was the wrong department.${waited}${ref}`;
      case 'authentication_required': return `${b.targetLabel} asked for your ${e.runtime.secretAsked ?? 'personal details'}, which only you should give, so I handed the call to you.${waited}`;
      case 'user_unavailable': return `A person at ${b.targetLabel} answered, but your phone did not.${waited}${callback ? ` They said to call back on ${showPhone(callback)}.` : ''}${ref}`;
      default: return `${e.outcomeNote ?? OUTCOME_TEXT[e.outcome!]}${waited}`;
    }
  }

  /* ---------- housekeeping ---------- */

  /** After a restart: errands whose call is still up will reconnect by themselves. The rest are settled here. */
  async recover(olderThanMs = 0) {
    for (const e of await this.d.repo.openErrands()) {
      if (clock.ms() - e.createdAt.getTime() < olderThanMs) continue;
      const sid = e.runtime.targetCallSid;
      if (e.status === 'queued' || !sid) { await this.finish(e.id, 'error', 'The service restarted before this call was placed.'); continue; }
      const status = await this.d.phone.callStatus(sid).catch(() => 'unknown');
      if (['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(status)) {
        const seconds = e.startedAt ? (clock.ms() - e.startedAt.getTime()) / 1000 : 0;
        await this.onStatus('target', e.id, { CallSid: sid, CallStatus: status, CallDuration: String(Math.round(seconds)) });
      }
    }
  }

  async tick() {
    const { repo, phone, cfg } = this.d;
    for (const { errand_id } of await repo.takeDueReminders()) {
      const e = await repo.errand(errand_id);
      if (!e) continue;
      const b = await repo.brief(e.briefId);
      this.text(e, `You asked me to remind you about ${b.targetLabel}. To have me call them again, open ${this.reportUrl(e)}`);
    }
    const before = new Date(clock.ms() - cfg.RETENTION_DAYS * 86_400_000);
    for (const r of await repo.expiredRecordings(before)) {
      await phone.deleteRecording(r.recording_sid);
      await repo.setRecording(r.call_sid, null, null);
      await repo.audit('agent', 'recording.expire', 'recording', r.recording_sid);
    }
    await repo.forget(before);
    // A status webhook sent while we were restarting is lost for good, so ask instead of waiting for it.
    await this.recover(60_000);
    // A call that nobody told us had ended would otherwise hold its slot for ever.
    for (const e of await repo.openErrands()) {
      const age = (clock.ms() - (e.startedAt ?? e.createdAt).getTime()) / 60_000;
      if (age > (cfg.MAX_HOLD_MINUTES + 35) * cfg.MAX_ATTEMPTS) await this.finish(e.id, 'error', 'This call ran past every limit and was closed.');
    }
  }
}
