import { randomUUID } from 'node:crypto';
import type { Db } from './index.js';
import { clock } from '../clock.js';
import { newCode, newToken, sha256, type Vault } from '../crypto.js';
import { redact } from '../domain/secrets.js';
import { BadTransition, canMove, finalStatus, isOver } from '../domain/state.js';
import type { Brief, Draft, DraftBody, Errand, HoldKind, Intent, Leg, MenuOption, Outcome, Promised, Runtime, Speaker, Status, User } from '../domain/types.js';
import type { Choice, LearnedNode } from '../brain/menu.js';
import type { Said } from '../brain/promises.js';

const OPEN = `status not in ('completed','failed','abandoned')`;
const num = (v: unknown) => Number(v ?? 0);

const toUser = (r: any): User => ({ id: r.id, phone: r.phone_e164, name: r.display_name, createdAt: r.created_at, spendCapPerDay: r.spend_cap_per_day, blockedAt: r.blocked_at });
const toErrand = (r: any): Errand => ({
  id: r.id, briefId: r.brief_id, userId: r.user_id, status: r.status, attempts: r.attempts, createdAt: r.created_at, startedAt: r.started_at,
  endedAt: r.ended_at, outcome: r.outcome_code, outcomeNote: r.outcome_note, reference: r.reference_number, spendCents: num(r.spend_cents),
  token: r.report_token, code: r.report_code, disputedAt: r.disputed_at, runtime: r.runtime ?? {}, metrics: r.metrics ?? {},
});
const toLeg = (r: any): Leg => ({
  id: r.id, errandId: r.errand_id, role: r.role, callSid: r.call_sid, from: r.from_e164, to: r.to_e164, direction: r.direction,
  startedAt: r.started_at, answeredAt: r.answered_at, endedAt: r.ended_at, status: r.status, recordingSid: r.recording_sid, recordingUrl: r.recording_url, recordingStartedAt: r.recording_started_at,
});

const toPromise = (r: any): Promised => ({
  id: r.id, errandId: r.errand_id, quote: r.quote, who: r.who, saidAt: r.said_at, dueAt: r.due_at, dated: r.dated,
  status: r.status, askAt: r.ask_at, asks: r.asks, callSid: r.call_sid, chasedBy: r.chased_by,
});

export class Repo {
  constructor(readonly db: Db, private vault: Vault) {}

  private toBrief = (r: any): Brief => ({
    id: r.id, userId: r.user_id, intent: r.intent, need: r.need, target: r.target_number_e164, targetLabel: r.target_label,
    identifiers: r.account_identifiers ? JSON.parse(this.vault.decrypt(r.account_identifiers)) : [],
    forbidden: r.forbidden_actions ?? [], preferredOutcome: r.preferred_outcome, handoffLine: r.handoff_line, confirmedAt: r.confirmed_at,
  });

  /* users */
  async userByPhone(phone: string): Promise<User> {
    const [r] = await this.db.query(
      `insert into users(id, phone_e164, created_at) values ($1,$2,$3)
       on conflict (phone_e164) do update set phone_e164 = excluded.phone_e164 returning *`, [randomUUID(), phone, clock.now()]);
    return toUser(r);
  }
  async user(id: string) { return toUser((await this.db.query(`select * from users where id=$1`, [id]))[0]); }
  async nameUser(id: string, name: string) { await this.db.query(`update users set display_name=$2 where id=$1`, [id, name.slice(0, 60)]); }

  /* briefs */
  async confirmBrief(b: { userId: string; intent: Intent; need: string; target: string; targetLabel: string; identifiers: { label: string; value: string }[]; forbidden: string[]; preferredOutcome: string | null }): Promise<Brief> {
    const [r] = await this.db.query(
      `insert into briefs(id,user_id,intent,need,target_number_e164,target_label,account_identifiers,forbidden_actions,preferred_outcome,created_at,confirmed_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) returning *`,
      [randomUUID(), b.userId, b.intent, b.need, b.target, b.targetLabel,
        b.identifiers.length ? this.vault.encrypt(JSON.stringify(b.identifiers)) : null,
        JSON.stringify(b.forbidden), b.preferredOutcome, clock.now()]);
    return this.toBrief(r);
  }
  async brief(id: string) { return this.toBrief((await this.db.query(`select * from briefs where id=$1`, [id]))[0]); }
  async lastBrief(userId: string): Promise<Brief | null> {
    const [r] = await this.db.query(`select * from briefs where user_id=$1 and confirmed_at is not null and need<>'' order by created_at desc limit 1`, [userId]);
    return r ? this.toBrief(r) : null;
  }
  async nameTarget(briefId: string, label: string) { await this.db.query(`update briefs set target_label=$2 where id=$1`, [briefId, label]); }
  async setHandoffLine(briefId: string, line: string) { await this.db.query(`update briefs set handoff_line=$2 where id=$1`, [briefId, line]); }

  /* drafts from the website */
  private toDraft = (r: any): Draft => ({ id: r.id, code: r.code, token: r.token, body: JSON.parse(this.vault.decrypt(r.body)), expiresAt: r.expires_at, errandId: r.errand_id });
  async createDraft(body: DraftBody, minutes: number): Promise<Draft> {
    let code = newCode();
    while (await this.draftByCode(code)) code = newCode();
    const [r] = await this.db.query(`insert into drafts(id,code,token,body,created_at,expires_at) values ($1,$2,$3,$4,$5,$6) returning *`,
      [randomUUID(), code, newToken(), this.vault.encrypt(JSON.stringify(body)), clock.now(), new Date(clock.ms() + minutes * 60_000)]);
    return this.toDraft(r);
  }
  async draftByCode(code: string): Promise<Draft | null> {
    const [r] = await this.db.query(`select * from drafts where code=$1 and expires_at>$2 and errand_id is null`, [code, clock.now()]);
    return r ? this.toDraft(r) : null;
  }
  async draftByToken(token: string): Promise<Draft | null> { const [r] = await this.db.query(`select * from drafts where token=$1`, [token]); return r ? this.toDraft(r) : null; }
  async dropDraft(token: string) { await this.db.query(`delete from drafts where token=$1 and errand_id is null`, [token]); }
  async draftBecame(id: string, errandId: string) { await this.db.query(`update drafts set errand_id=$2 where id=$1`, [id, errandId]); }

  /* errands */
  async createErrand(b: Brief): Promise<Errand> {
    const [r] = await this.db.query(
      `insert into errands(id,brief_id,user_id,status,created_at,report_token,report_code) values ($1,$2,$3,'queued',$4,$5,$6) returning *`,
      [randomUUID(), b.id, b.userId, clock.now(), newToken(), newCode()]);
    return toErrand(r);
  }
  async errand(id: string): Promise<Errand | null> {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    const [r] = await this.db.query(`select * from errands where id=$1`, [id]);
    return r ? toErrand(r) : null;
  }
  async errandByToken(token: string) { const [r] = await this.db.query(`select * from errands where report_token=$1`, [token]); return r ? toErrand(r) : null; }
  async errandByCode(code: string, lastFour: string) {
    const [r] = await this.db.query(
      `select e.* from errands e join users u on u.id=e.user_id where e.report_code=$1 and right(u.phone_e164,4)=$2 order by e.created_at desc limit 1`, [code, lastFour]);
    return r ? toErrand(r) : null;
  }
  async activeErrand(userId: string) { const [r] = await this.db.query(`select * from errands where user_id=$1 and ${OPEN} order by created_at desc limit 1`, [userId]); return r ? toErrand(r) : null; }
  async openErrands() { return (await this.db.query(`select * from errands where ${OPEN} order by created_at`)).map(toErrand); }
  async recentErrands(limit: number) { return (await this.db.query(`select * from errands order by created_at desc limit $1`, [limit])).map(toErrand); }

  /** Moves an errand, or throws. The where clause makes it safe against a webhook arriving twice. */
  async move(id: string, to: Exclude<Status, 'completed' | 'failed' | 'abandoned'>): Promise<Errand> {
    for (;;) {
      const now = await this.errand(id);
      if (!now) throw new Error(`no errand ${id}`);
      if (now.status === to) return now;
      if (!canMove(now.status, to)) throw new BadTransition(now.status, to);
      const [r] = await this.db.query(
        `update errands set status=$3, started_at=coalesce(started_at,$4) where id=$1 and status=$2 returning *`, [id, now.status, to, clock.now()]);
      if (r) return toErrand(r);
    }
  }
  /** Ends an errand once. Returns null if something else already ended it. */
  async close(id: string, outcome: Outcome, note: string | null): Promise<Errand | null> {
    const [r] = await this.db.query(
      `update errands set status=$2, outcome_code=$3, outcome_note=$4, ended_at=$5 where id=$1 and ${OPEN} returning *`,
      [id, finalStatus(outcome), outcome, note, clock.now()]);
    return r ? toErrand(r) : null;
  }
  async reviseOutcome(id: string, outcome: Outcome) { await this.db.query(`update errands set outcome_code=$2 where id=$1 and status='completed'`, [id, outcome]); }
  async countAttempt(id: string) { await this.db.query(`update errands set attempts=attempts+1 where id=$1`, [id]); }
  async patchRuntime(id: string, p: Partial<Runtime>) { await this.db.query(`update errands set runtime = runtime || $2::jsonb where id=$1`, [id, JSON.stringify(p)]); }
  async metric(id: string, name: string, ms: number) { await this.db.query(`update errands set metrics = metrics || $2::jsonb where id=$1`, [id, JSON.stringify({ [name]: Math.round(ms) })]); }
  async setReference(id: string, ref: string) { await this.db.query(`update errands set reference_number=$2 where id=$1 and report_code<>''`, [id, ref]); }
  async dispute(id: string) { await this.db.query(`update errands set disputed_at=coalesce(disputed_at,$2) where id=$1`, [id, clock.now()]); }

  /* legs */
  async addLeg(l: { errandId: string; role: Leg['role']; callSid: string; from: string; to: string; direction: Leg['direction']; startedAt?: Date; answeredAt?: Date; endedAt?: Date; status?: string }): Promise<Leg> {
    const [r] = await this.db.query(
      `insert into call_legs(id,errand_id,role,call_sid,from_e164,to_e164,direction,started_at,answered_at,ended_at,status)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (call_sid) do update set errand_id=excluded.errand_id returning *`,
      [randomUUID(), l.errandId, l.role, l.callSid, l.from, l.to, l.direction, l.startedAt ?? clock.now(), l.answeredAt ?? null, l.endedAt ?? null, l.status ?? 'queued']);
    return toLeg(r);
  }
  async leg(callSid: string) { const [r] = await this.db.query(`select * from call_legs where call_sid=$1`, [callSid]); return r ? toLeg(r) : null; }
  async legs(errandId: string) { return (await this.db.query(`select * from call_legs where errand_id=$1 order by started_at`, [errandId])).map(toLeg); }
  async legAnswered(callSid: string) { await this.db.query(`update call_legs set status='in-progress', answered_at=coalesce(answered_at,$2) where call_sid=$1 and ended_at is null`, [callSid, clock.now()]); }
  /** True the first time only, so a repeated status webhook cannot bill a call twice. */
  async legEnded(callSid: string, status: string): Promise<boolean> {
    return (await this.db.query(`update call_legs set status=$2, ended_at=$3 where call_sid=$1 and ended_at is null returning id`, [callSid, status, clock.now()])).length > 0;
  }
  async setRecording(callSid: string, sid: string | null, url: string | null) { await this.db.query(`update call_legs set recording_sid=$2, recording_url=$3 where call_sid=$1`, [callSid, sid, url]); }

  async recordingBegan(callSid: string, at: Date) { await this.db.query(`update call_legs set recording_started_at=$2 where call_sid=$1`, [callSid, at]); }

  /* promises */
  async addPromises(errandId: string, said: Said[], askThem: boolean) {
    for (const p of said) {
      await this.db.query(
        `insert into promises(id,errand_id,quote,who,said_at,due_at,dated,ask_at) select $1,$2,$3,$4,$5,$6,$7,$8
         where not exists (select 1 from promises where errand_id=$2 and (due_at=$6 or (dated=false and $7=false)))
           and exists (select 1 from errands where id=$2 and report_code<>'') on conflict do nothing`,
        [randomUUID(), errandId, p.quote, p.who, p.at, p.due, p.dated, askThem ? new Date(p.due.getTime() + 60_000) : null]);
    }
  }
  async promise(id: string): Promise<Promised | null> {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    const [r] = await this.db.query(`select * from promises where id=$1`, [id]);
    return r ? toPromise(r) : null;
  }
  async promises(errandId: string) { return (await this.db.query(`select * from promises where errand_id=$1 order by said_at`, [errandId])).map(toPromise); }
  /** The promise that made this call necessary. */
  async promiseBehind(errandId: string) { const [r] = await this.db.query(`select * from promises where chased_by=$1`, [errandId]); return r ? toPromise(r) : null; }
  /** Everything they said before this call about the same matter, oldest first. */
  async trailBefore(errandId: string): Promise<Promised[]> {
    const trail: Promised[] = [];
    for (let p = await this.promiseBehind(errandId); p && trail.length < 20; p = await this.promiseBehind(p.errandId)) trail.unshift(p);
    return trail;
  }
  /** Claims promises that are due for ten minutes, so nothing rings twice and a crash before the call loses nothing. */
  async takeDuePromises() { return (await this.db.query(`update promises set ask_at=$2 where status='waiting' and ask_at<=$1 returning *`, [clock.now(), new Date(clock.ms() + 600_000)])).map(toPromise); }
  async askAgain(id: string, at: Date | null) { await this.db.query(`update promises set ask_at=$2 where id=$1 and status='waiting'`, [id, at]); }
  async asked(id: string, callSid: string) { await this.db.query(`update promises set asks=asks+1, call_sid=$2 where id=$1`, [id, callSid]); }
  async settlePromise(id: string, status: Exclude<Promised['status'], 'waiting'>) { await this.db.query(`update promises set status=$2, ask_at=null where id=$1`, [id, status]); }
  /** Takes back an answer. The call on the day comes back with it, if the day is still ahead. */
  async reopenPromise(id: string, askThem: boolean) { await this.db.query(`update promises set status='waiting', ask_at=case when $2 and asks=0 and due_at>$3 then due_at + interval '1 minute' end where id=$1 and status<>'waiting'`, [id, askThem, clock.now()]); }
  /** Ties the broken promise to the call that quotes it. */
  async startChase(id: string, errandId: string) { await this.db.query(`update promises set status='broken', ask_at=null, chased_by=$2 where id=$1`, [id, errandId]); }
  async wordKept() {
    return this.db.query<{ number: string; label: string; kept: number; broken: number; waiting: number }>(
      `select b.target_number_e164 as number, max(b.target_label) as label, count(*) filter (where p.status='kept')::int as kept,
              count(*) filter (where p.status='broken')::int as broken, count(*) filter (where p.status='waiting')::int as waiting
       from promises p join errands e on e.id=p.errand_id join briefs b on b.id=e.brief_id group by 1 order by 4 desc, 3 desc limit 50`);
  }

  /* menus */
  async addMenuNode(n: { errandId: string; target: string; intent: Intent; transcript: string; options: MenuOption[]; choice: Choice; callSid: string }) {
    await this.db.query(
      `insert into menu_nodes(id,errand_id,target_number_e164,intent,captured_at,expires_at,transcript,options,chosen_digit,chosen_label,confidence,chosen_by,source_call_sid)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [randomUUID(), n.errandId, n.target, n.intent, clock.now(), new Date(clock.ms() + 30 * 86_400_000), n.transcript, JSON.stringify(n.options), n.choice.digit, n.choice.label, n.choice.confidence, n.choice.by, n.callSid]);
  }
  async menuNodes(errandId: string) { return this.db.query(`select * from menu_nodes where errand_id=$1 order by captured_at`, [errandId]); }
  async markMenusWorked(callSid: string) { await this.db.query(`update menu_nodes set worked=true where source_call_sid=$1`, [callSid]); }
  async learnedMenus(target: string, intent: Intent): Promise<LearnedNode[]> {
    return (await this.db.query(
      `select transcript, chosen_digit as digit, chosen_label as label from menu_nodes
       where target_number_e164=$1 and intent=$2 and worked and expires_at>$3 order by captured_at desc limit 20`, [target, intent, clock.now()])) as LearnedNode[];
  }

  /* holds */
  async openHold(legId: string, kind: HoldKind, human: number): Promise<string> {
    const id = randomUUID();
    await this.db.query(`update hold_periods set ended_at=$2 where call_leg_id=$1 and ended_at is null`, [legId, clock.now()]);
    await this.db.query(`insert into hold_periods(id,call_leg_id,started_at,kind,human_confidence) values ($1,$2,$3,$4,$5)`, [id, legId, clock.now(), kind, human]);
    return id;
  }
  async closeHold(legId: string) { await this.db.query(`update hold_periods set ended_at=$2 where call_leg_id=$1 and ended_at is null`, [legId, clock.now()]); }
  async holds(errandId: string) {
    return this.db.query<{ kind: HoldKind; started_at: Date; ended_at: Date | null; human_confidence: number }>(
      `select h.* from hold_periods h join call_legs l on l.id=h.call_leg_id where l.errand_id=$1 order by h.started_at`, [errandId]);
  }

  /* handoffs */
  async addHandoff(errandId: string, words: string, confidence: number): Promise<string> {
    const id = randomUUID();
    await this.db.query(`insert into handoffs(id,errand_id,detected_at,first_words,confidence) values ($1,$2,$3,$4,$5)`, [id, errandId, clock.now(), redact(words), confidence]);
    return id;
  }
  async patchHandoff(id: string, p: { bridge_started_at?: Date; bridge_ended_at?: Date; user_answered?: boolean; callback_number_taken?: string }) {
    const keys = Object.keys(p) as (keyof typeof p)[];
    if (keys.length) await this.db.query(`update handoffs set ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')} where id=$1`, [id, ...keys.map((k) => p[k])]);
  }
  async handoffs(errandId: string) { return this.db.query(`select * from handoffs where errand_id=$1 order by detected_at`, [errandId]); }

  /* transcript */
  async line(errandId: string, speaker: Speaker, text: string) { await this.db.query(`insert into transcript_lines(errand_id,at,speaker,text) values ($1,$2,$3,$4)`, [errandId, clock.now(), speaker, redact(text)]); }
  async transcript(errandId: string) { return this.db.query<{ id: number; at: Date; speaker: Speaker; text: string }>(`select id::int as id, at, speaker, text from transcript_lines where errand_id=$1 order by id`, [errandId]); }

  /* money */
  async charge(c: { errandId?: string | null; legId?: string | null; userId?: string | null; kind: string; units: number; unitPrice: number }) {
    const amount = c.units * c.unitPrice;
    if (!(amount > 0)) return;
    await this.db.query(`insert into spend_ledger(id,errand_id,leg_id,user_id,kind,units,unit_price,amount_cents,at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [randomUUID(), c.errandId ?? null, c.legId ?? null, c.userId ?? null, c.kind, c.units, c.unitPrice, amount, clock.now()]);
    if (c.errandId) await this.db.query(`update errands set spend_cents=(select coalesce(sum(amount_cents),0) from spend_ledger where errand_id=$1) where id=$1`, [c.errandId]);
    if (c.legId) await this.db.query(`update call_legs set cost_cents=(select coalesce(sum(amount_cents),0) from spend_ledger where leg_id=$1) where id=$1`, [c.legId]);
  }
  async spentSince(since: Date, userId?: string): Promise<number> {
    const [r] = await this.db.query(`select coalesce(sum(amount_cents),0) as c from spend_ledger where at>=$1 ${userId ? 'and user_id=$2' : ''}`, userId ? [since, userId] : [since]);
    return num(r?.c);
  }
  async ledger(errandId: string) { return this.db.query(`select kind, sum(units)::float as units, sum(amount_cents)::float as cents from spend_ledger where errand_id=$1 group by kind order by cents desc`, [errandId]); }

  /* reports */
  async saveReport(r: { errandId: string; summary: string; menuPath: object[]; holdSeconds: number; outcome: Outcome; reference: string | null; recordingUrl: string | null; transcriptUrl: string | null }) {
    await this.db.query(
      `insert into reports(id,errand_id,summary,menu_path,hold_seconds,outcome,reference_number,recording_url,transcript_url,created_at)
       select $1::uuid,$2::uuid,$3,$4::jsonb,$5::int,$6,$7,$8,$9,$10::timestamptz where exists (select 1 from errands where id=$2::uuid and report_code<>'')
       on conflict (errand_id) do update set summary=excluded.summary, menu_path=excluded.menu_path, hold_seconds=excluded.hold_seconds,
         outcome=excluded.outcome, reference_number=excluded.reference_number, recording_url=excluded.recording_url`,
      [randomUUID(), r.errandId, r.summary, JSON.stringify(r.menuPath), Math.round(r.holdSeconds), r.outcome, r.reference, r.recordingUrl, r.transcriptUrl, clock.now()]);
  }
  async report(errandId: string) { return (await this.db.query(`select * from reports where errand_id=$1`, [errandId]))[0] ?? null; }

  /* operator */
  async audit(actor: 'user' | 'operator' | 'agent', action: string, objectType: string, objectId: string, payload: unknown = {}) {
    await this.db.query(`insert into audit_events(id,actor,action,object_type,object_id,payload_hash,at) values ($1,$2,$3,$4,$5,$6,$7)`,
      [randomUUID(), actor, action, objectType, objectId, sha256(JSON.stringify(payload)), clock.now()]);
  }
  async block(number: string, reason: string) { await this.db.query(`insert into blocklist(number_e164,reason,created_at) values ($1,$2,$3) on conflict (number_e164) do update set reason=excluded.reason`, [number, reason, clock.now()]); }
  async unblock(number: string) { await this.db.query(`delete from blocklist where number_e164=$1`, [number]); }
  async blocked(number: string): Promise<string | null> { return (await this.db.query(`select reason from blocklist where number_e164=$1`, [number]))[0]?.reason ?? null; }
  async blocklist() { return this.db.query(`select * from blocklist order by created_at desc`); }
  async searchErrands(o: { q: string; show: 'all' | 'connected' | 'missed'; limit: number; offset: number }) {
    const text = o.q.trim();
    const digits = text.replace(/\D/g, '');
    return this.db.query(
      `select e.id, e.report_token as token, e.status, e.outcome_code as outcome, e.created_at, e.spend_cents::float as cents, e.reference_number as reference, e.attempts,
              b.target_label as label, b.target_number_e164 as number, b.need, coalesce(r.hold_seconds,0) as hold
       from errands e join briefs b on b.id=e.brief_id left join reports r on r.errand_id=e.id
       where ($1='' or b.target_label ilike '%'||$1||'%' or e.reference_number ilike $1||'%' or ($2<>'' and b.target_number_e164 like '%'||$2||'%'))
         and ($3='all' or ($3='connected' and e.outcome_code in ('connected','not_heard','wrong_department','authentication_required'))
              or ($3='missed' and e.ended_at is not null and e.outcome_code not in ('connected','not_heard','wrong_department','authentication_required')))
       order by e.created_at desc limit $4 offset $5`,
      [text.replace(/[%_\\]/g, '\\$&'), digits.length >= 4 ? digits : '', o.show, o.limit, o.offset]);
  }
  async outcomesSince(since: Date) {
    return this.db.query<{ outcome: Outcome; count: number }>(`select outcome_code as outcome, count(*)::int as count from errands where created_at>=$1 and outcome_code is not null group by 1 order by 2 desc`, [since]);
  }
  async failuresByNumber() {
    return this.db.query(
      `select b.target_number_e164 as number, max(b.target_label) as label, e.outcome_code as outcome, count(*)::int as count, max(e.ended_at) as last
       from errands e join briefs b on b.id=e.brief_id
       where e.status='failed' and e.outcome_code not in ('outside_hours','spend_cap') group by 1,3 order by 4 desc, 5 desc limit 20`);
  }

  /* follow-up and retention */
  async remind(errandId: string, due: Date) {
    await this.db.query(`delete from reminders where errand_id=$1 and sent_at is null`, [errandId]);
    await this.db.query(`insert into reminders(id,errand_id,due_at) values ($1,$2,$3)`, [randomUUID(), errandId, due]);
  }
  /** Claims due reminders atomically, so two processes never send the same one. */
  async takeDueReminders() { return this.db.query<{ errand_id: string }>(`update reminders set sent_at=$1 where sent_at is null and due_at<=$1 returning errand_id`, [clock.now()]); }
  async expiredRecordings(before: Date) {
    return this.db.query<{ call_sid: string; recording_sid: string }>(
      `select l.call_sid, l.recording_sid from call_legs l join errands e on e.id=l.errand_id
       where l.recording_sid is not null and e.disputed_at is null and e.status in ('completed','failed','abandoned') and e.ended_at<$1 limit 50`, [before]);
  }
  /** The caller asked for this call to be forgotten. What it cost and how it ended stay, without anything that says who or why. */
  async erase(errandId: string) {
    const q = (sql: string) => this.db.query(sql, [errandId]);
    await q(`update errands set disputed_at=null, reference_number=null, outcome_note=null, runtime='{}', report_token=gen_random_uuid()::text, report_code='' where id=$1`);
    await q(`update call_legs set recording_sid=null, recording_url=null where errand_id=$1`);
    await q(`delete from transcript_lines where errand_id=$1`);
    await q(`delete from reports where errand_id=$1`);
    await q(`delete from reminders where errand_id=$1`);
    await q(`delete from promises where errand_id=$1`);
    await q(`update promises set chased_by=null where chased_by=$1`);
    await q(`delete from drafts where errand_id=$1`);
    await q(`update handoffs set first_words='', callback_number_taken=null where errand_id=$1`);
    // "Call them again" shares one brief between errands, so it goes with the last of them.
    await q(`update briefs b set need='', account_identifiers=null, forbidden_actions='[]', preferred_outcome=null, notes=null, handoff_line=null
             from errands e where e.id=$1 and b.id=e.brief_id and not exists (select 1 from errands o where o.brief_id=b.id and o.id<>$1 and o.report_code<>'')`);
  }

  /** Identifiers and what was said go on the same schedule as the audio. The outcome and the ledger stay. */
  async forget(before: Date) {
    await this.db.query(`update briefs b set account_identifiers=null where account_identifiers is not null and not exists (
      select 1 from errands e where e.brief_id=b.id and (e.disputed_at is not null or e.status not in ('completed','failed','abandoned') or e.ended_at>=$1)) and b.created_at<$1`, [before]);
    await this.db.query(`delete from transcript_lines t using errands e where e.id=t.errand_id and e.disputed_at is null and e.status in ('completed','failed','abandoned') and e.ended_at<$1`, [before]);
    await this.db.query(`delete from drafts where expires_at<$1`, [new Date(clock.ms() - 86_400_000)]);
  }
}
export { isOver };
