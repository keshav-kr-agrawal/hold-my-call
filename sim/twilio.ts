import { randomBytes } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import twilio from 'twilio';
import { WebSocket } from 'ws';
import { clock } from '../src/clock.js';
import { speechMs } from '../src/domain/words.js';
import type { PlaceCall, RecordingFile, Telephony } from '../src/telephony/types.js';

/**
 * A stand-in for Twilio that runs in this process. It fetches TwiML from the real HTTP server
 * with real signatures, opens real Conversation Relay sockets, and moves words instead of audio.
 * What it cannot show is how speech recognition, latency or a real call centre behave.
 */
export interface Person {
  /** Everything this phone's owner hears. */
  hear(text: string, line: Line): void;
  digits?(d: string, line: Line): void;
  answered?(line: Line): void;
  hungUp?(line: Line): void;
}
export interface PhoneBook {
  /** How a dialled number behaves. A string is a TwiML URL: the number belongs to the app too. */
  [number: string]: { answer: Person; ringMs?: number; amd?: 'human' | 'machine_start' } | { twiml: string; status?: string } | { fails: 'busy' | 'no-answer' };
}
type Node = { name: string; attrs: Record<string, string>; children: Node[]; text: string };

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', preserveOrder: true, parseAttributeValue: false, parseTagValue: false });
function parse(doc: string): Node[] {
  const walk = (raw: any[]): Node[] => raw.filter((n) => !('#text' in n) && !('?xml' in n)).map((n) => {
    const name = Object.keys(n).find((k) => k !== ':@')!;
    return { name, attrs: n[':@'] ?? {}, children: walk(n[name]), text: n[name].filter((c: any) => '#text' in c).map((c: any) => c['#text']).join('') };
  });
  return walk(xml.parse(doc))[0]?.children ?? [];
}
const newSid = (p: string) => p + randomBytes(16).toString('hex');

export class Line {
  sid = newSid('CA');
  status = 'queued';
  answeredAt = 0;
  /** The other end: a person, or another line when both numbers are ours. */
  far: Person | Line | null = null;
  room: string | null = null;
  label = '';
  private ws: WebSocket | null = null;
  private queue: Promise<void> = Promise.resolve();
  private onKey: ((d: string) => void) | null = null;
  private relayDone: ((form: Record<string, string>) => void) | null = null;
  private relayStart = 0;
  private transcriptUrl: string | null = null;
  over = false;
  /** Something is listening: the app's relay, or the other people in the room. */
  get heard() { return !!this.ws || !!this.room; }

  constructor(readonly net: SimTwilio, readonly from: string, readonly to: string, readonly direction: 'inbound' | 'outbound-api', readonly statusUrl?: string) { net.lines.set(this.sid, this); }

  form(extra: Record<string, string> = {}) {
    return { CallSid: this.sid, AccountSid: this.net.accountSid, From: this.from, To: this.to, Direction: this.direction, CallStatus: this.status, ...extra };
  }
  async notify(status: string, extra: Record<string, string> = {}) {
    this.status = status;
    if (this.statusUrl) await this.net.post(this.statusUrl, this.form(extra)).catch(() => {});
  }

  /* what the app plays, on its way to the far end */
  private async play(text: string) {
    if (this.over) return;
    // A recognizer reports words as they are spoken, not once per sentence.
    for (const until = clock.ms() + speechMs(text); clock.ms() < until;) { this.farPartial(text); await clock.sleep(Math.min(400, until - clock.ms())); if (this.over) return; }
    if (this.far instanceof Line) this.far.receive(text); else this.far?.hear(text, this);
  }
  private farPartial(text: string) { if (this.far instanceof Line) this.far.partial(text); }
  partial(text: string) { this.ws?.send(JSON.stringify({ type: 'prompt', voicePrompt: text.slice(0, 12), lang: 'en-US', last: false })); }

  /** Words arriving from the far end. */
  receive(text: string) {
    if (this.over) return;
    if (this.ws) this.ws.send(JSON.stringify({ type: 'prompt', voicePrompt: text, lang: 'en-US', last: true }));
    else if (this.room) this.net.toRoom(this, text);
  }
  press(d: string) {
    for (const one of d.replace(/w/gi, '')) {
      if (this.onKey) { const k = this.onKey; this.onKey = null; k(one); }
      else this.ws?.send(JSON.stringify({ type: 'dtmf', digit: one }));
    }
  }
  /** Mixed audio from the conference reaches this line's far end. */
  fromRoom(text: string) {
    if (this.transcriptUrl) void this.transcribe(text, 'outbound_track');
    if (this.far instanceof Line) { this.far.partial(text); this.far.receive(text); } else this.far?.hear(text, this);
  }
  transcribe(text: string, track: string) {
    if (!this.transcriptUrl) return;
    return this.net.post(this.transcriptUrl, { TranscriptionEvent: 'transcription-content', CallSid: this.sid, Track: track, TranscriptionData: JSON.stringify({ transcript: text, confidence: 0.94 }), Final: 'true' }).catch(() => {});
  }

  async run(url: string, extra: Record<string, string> = {}): Promise<void> {
    if (this.over) return;
    const nodes = parse(await this.net.post(url, this.form(extra)));
    for (const n of nodes) {
      if (this.over) return;
      switch (n.name) {
        case 'Say': await this.play(n.text); break;
        case 'Play': await clock.sleep(15_000); break;
        case 'Pause': await clock.sleep(Number(n.attrs.length ?? 1) * 1000); break;
        case 'Hangup': return this.hangup();
        case 'Redirect': return this.run(new URL(n.text, url).href);
        case 'Start': for (const c of n.children) if (c.name === 'Transcription') this.transcriptUrl = c.attrs.statusCallbackUrl ?? null; break;
        case 'Gather': {
          const key = await this.gather(n);
          if (key) return this.run(n.attrs.action ?? url, { Digits: key });
          break;
        }
        case 'Connect': return this.run(n.attrs.action!, await this.relay(n.children[0]!));
        case 'Dial': {
          const c = n.children[0];
          if (c?.name === 'Conference') { await this.net.join(this, c); return; }
          break;
        }
        default: throw new Error(`simulator does not speak <${n.name}>`);
      }
    }
    if (!this.over) this.hangup();
  }
  private gather(n: Node): Promise<string | null> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (v: string | null) => { if (!settled) { settled = true; this.onKey = null; resolve(v); } };
      this.onKey = done;
      void (async () => {
        // Sentence by sentence, the way a recognizer reports a long recorded menu.
        for (const s of n.children.flatMap((c) => c.text.match(/[^.]+\./g) ?? [])) { if (settled || this.over) return; await this.play(s.trim()); }
        await clock.sleep(Number(n.attrs.timeout ?? 5) * 1000);
        done(null);
      })();
    });
  }

  private relay(n: Node): Promise<Record<string, string>> {
    return new Promise((resolve) => {
      this.relayStart = clock.ms();
      const session = newSid('VX');
      let settled = false;
      this.relayDone = (f) => { if (settled) return; settled = true; const ws = this.ws; this.ws = null; ws?.close(); resolve({ SessionId: session, SessionDuration: String(Math.round((clock.ms() - this.relayStart) / 1000)), ...f }); };
      const open = (type: 'initial' | 'reconnect', tries = 0) => {
        const url = n.attrs.url!;
        const ws = new WebSocket(this.net.local(url), { headers: { 'x-twilio-signature': twilio.getExpectedTwilioSignature(this.net.authToken, url, {}) } });
        ws.on('open', () => {
          this.ws = ws;
          const customParameters = Object.fromEntries(n.children.filter((c) => c.name === 'Parameter').map((c) => [c.attrs.name!, c.attrs.value!]));
          ws.send(JSON.stringify({ type: 'setup', sessionId: session, callSid: this.sid, from: this.from, to: this.to, direction: this.direction, customParameters, connectionType: type }));
        });
        ws.on('message', (raw) => this.fromApp(JSON.parse(raw.toString())));
        ws.on('error', () => {});
        ws.on('close', () => {
          if (settled || this.over) return;
          this.ws = null;
          if (tries < 3 && n.attrs.applicationReconnect === 'true') setTimeout(() => { if (!settled && !this.over) open('reconnect', tries + 1); }, 150);
          else this.relayDone?.({ SessionStatus: 'failed', ErrorCode: '64105' });
        });
      };
      open('initial');
    });
  }
  private fromApp(m: any) {
    this.net.checkRelayMessage(m);
    if (m.type === 'text') this.queue = this.queue.then(() => this.play(m.token));
    else if (m.type === 'sendDigits') { if (this.far instanceof Line) this.far.press(m.digits); else this.far?.digits?.(m.digits, this); }
    else if (m.type === 'end') void this.relayDone?.({ SessionStatus: 'ended', HandoffData: m.handoffData ?? '' });
  }
  /** Cuts the app's socket the way a deploy or a network fault would. */
  dropSocket() { this.ws?.terminate(); }

  hangup(status = 'completed') {
    if (this.over) return;
    this.over = true;
    this.relayDone?.({ SessionStatus: 'completed', CallStatus: 'completed' });
    this.net.leave(this);
    const seconds = this.answeredAt ? Math.round((clock.ms() - this.answeredAt) / 1000) : 0;
    void this.notify(status, { CallDuration: String(seconds) });
    void this.net.finishRecording(this);
    if (this.far instanceof Line) this.far.hangup(); else this.far?.hungUp?.(this);
  }
}

export class SimTwilio implements Telephony {
  lines = new Map<string, Line>();
  texts: { to: string; body: string }[] = [];
  deleted: string[] = [];
  book: PhoneBook = {};
  smsWorks = true;
  problems: string[] = [];
  private rooms = new Map<string, { members: Line[]; callback: string }>();
  private recordings = new Map<string, { sid: string; callback: string; from: number; stopped: boolean }>();

  constructor(readonly opts: { publicUrl: string; localUrl: string; accountSid: string; authToken: string }) {}
  get accountSid() { return this.opts.accountSid; }
  get authToken() { return this.opts.authToken; }
  local(url: string) { return url.replace(this.opts.publicUrl.replace(/^https/, 'wss'), this.opts.localUrl.replace(/^http/, 'ws')).replace(this.opts.publicUrl, this.opts.localUrl); }

  async post(url: string, form: Record<string, string>): Promise<string> {
    const r = await fetch(this.local(url), {
      method: 'POST', body: new URLSearchParams(form),
      headers: { 'x-twilio-signature': twilio.getExpectedTwilioSignature(this.authToken, url, form) },
    });
    if (r.status >= 400) { this.problems.push(`${r.status} from ${new URL(url).pathname}`); throw new Error(`${r.status} from ${url}`); }
    return r.text();
  }
  /** The same strictness Twilio documents: unknown fields and bad digits are rejected with 64107. */
  checkRelayMessage(m: any) {
    const allowed: Record<string, string[]> = { text: ['type', 'token', 'last', 'lang', 'interruptible', 'preemptible'], sendDigits: ['type', 'digits'], end: ['type', 'handoffData'] };
    const extra = Object.keys(m).filter((k) => !allowed[m.type]?.includes(k));
    if (!allowed[m.type] || extra.length) this.problems.push(`64107 ${m.type} ${extra.join()}`);
    if (m.type === 'sendDigits' && !/^[0-9w#*]+$/.test(m.digits)) this.problems.push(`64107 digits ${m.digits}`);
  }

  /** Someone dials one of the app's own numbers. */
  async dialIn(from: string, to: string, url: string, person: Person, statusUrl?: string): Promise<Line> {
    const line = new Line(this, from, to, 'inbound', statusUrl);
    line.far = person; line.status = 'in-progress'; line.answeredAt = clock.ms();
    person.answered?.(line);
    void line.run(url).catch((err) => this.problems.push(String(err)));
    return line;
  }

  async placeCall(c: PlaceCall) {
    const line = new Line(this, c.from, c.to, 'outbound-api', c.statusCallback);
    const entry = this.book[c.to];
    void (async () => {
      await line.notify('ringing');
      if (!entry) return line.hangup('failed');
      if ('fails' in entry) { await clock.sleep(entry.fails === 'busy' ? 2_000 : (c.ringSeconds ?? 45) * 1000); return line.hangup(entry.fails); }
      await clock.sleep('twiml' in entry ? 2_000 : entry.ringMs ?? 6_000);
      if (line.over) return;
      line.answeredAt = clock.ms();
      await line.notify('in-progress');
      if ('twiml' in entry) {
        const other = new Line(this, c.from, c.to, 'inbound', entry.status);
        other.status = 'in-progress'; other.answeredAt = clock.ms();
        other.far = line; line.far = other;
        void other.run(entry.twiml).catch((err) => this.problems.push(String(err)));
      } else { line.far = entry.answer; entry.answer.answered?.(line); }
      if (c.amdCallback) void clock.sleep(2_500).then(() => (line.over ? '' : this.post(c.amdCallback!, line.form({ AnsweredBy: 'answer' in entry ? entry.amd ?? 'human' : 'human' })))).catch(() => {});
      await line.run(c.url);
    })().catch((err) => { this.problems.push(String(err)); line.hangup('failed'); });
    return { sid: line.sid };
  }

  /* conferences */
  async join(line: Line, conf: Node) {
    const name = conf.text;
    const room = this.rooms.get(name) ?? { members: [], callback: conf.attrs.statusCallback! };
    this.rooms.set(name, room);
    line.room = name; line.label = conf.attrs.participantLabel ?? '';
    room.members.push(line);
    await this.post(room.callback, line.form({ StatusCallbackEvent: 'participant-join', FriendlyName: name, ParticipantLabel: line.label }));
  }
  toRoom(from: Line, text: string) {
    void from.transcribe(text, 'inbound_track');
    for (const m of this.rooms.get(from.room!)?.members ?? []) if (m !== from) m.fromRoom(text);
  }
  leave(line: Line) {
    const room = line.room ? this.rooms.get(line.room) : null;
    if (!room) return;
    this.rooms.delete(line.room!);
    void this.post(room.callback, { StatusCallbackEvent: 'conference-end', FriendlyName: line.room!, ReasonConferenceEnded: 'participant-with-end-conference-on-exit-left' }).catch(() => {});
    for (const m of room.members) if (m !== line) m.hangup();
  }

  /* everything else the app asks for */
  async hangup(sid: string) { this.lines.get(sid)?.hangup(); }
  async callStatus(sid: string) { return this.lines.get(sid)?.status ?? 'completed'; }
  async sendSms(to: string, body: string) { if (!this.smsWorks) return { sent: false, reason: '30034 unregistered number' }; this.texts.push({ to, body }); return { sent: true }; }
  async startRecording(callSid: string, callback: string) { const sid = newSid('RE'); this.recordings.set(callSid, { sid, callback, from: clock.ms(), stopped: false }); return { sid }; }
  pauses: boolean[] = [];
  async pauseRecording(_callSid: string, _sid: string, paused: boolean) { this.pauses.push(paused); }
  async stopRecording(callSid: string) { const r = this.recordings.get(callSid); if (r) r.stopped = true; }
  async finishRecording(line: Line) {
    const r = this.recordings.get(line.sid);
    if (!r) return;
    await clock.sleep(2_000);
    await this.post(r.callback, { CallSid: line.sid, RecordingSid: r.sid, RecordingStatus: 'completed', RecordingDuration: String(Math.round((clock.ms() - r.from) / 1000)), RecordingUrl: `https://api.twilio.com/${r.sid}` }).catch(() => {});
  }
  recordingStopped = (callSid: string) => this.recordings.get(callSid)?.stopped ?? null;
  async deleteRecording(sid: string) { this.deleted.push(sid); }
  async fetchRecording(_sid: string): Promise<RecordingFile> {
    const { readFile } = await import('node:fs/promises');
    const body = await readFile(new URL('../assets/hold.mp3', import.meta.url)); // the simulator has no audio of its own
    return { status: 200, headers: { 'content-type': 'audio/mpeg', 'content-length': String(body.length) }, body: new Blob([new Uint8Array(body)]).stream() as any };
  }
}
