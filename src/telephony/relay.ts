import type { WebSocket } from 'ws';
import { clock } from '../clock.js';
import { speechMs } from '../domain/words.js';

export interface Setup {
  sessionId: string; callSid: string; from: string; to: string; direction: string;
  customParameters?: Record<string, string>;
  connectionType?: 'initial' | 'reconnect';
}
export interface RelayHandler {
  onSetup?(s: Setup): void | Promise<void>;
  /** A finished utterance from the other side. */
  onSpeech(text: string): void | Promise<void>;
  /** Someone is mid-sentence. Fires before onSpeech, and never waits in the queue. */
  onPartial?(text: string): void;
  onDigit?(digit: string): void | Promise<void>;
  onInterrupt?(heard: string): void;
  onClose?(): void;
}

/** One Conversation Relay socket: Twilio's JSON on one side, plain method calls on the other. */
export class Relay {
  private speakingUntil = 0;
  private queue: Promise<unknown> = Promise.resolve();
  ended = false;

  constructor(private ws: WebSocket, private handler: RelayHandler, private log: { warn: Function; error: Function }) {
    ws.on('message', (raw) => {
      let m: any;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      this.accept(m);
    });
    ws.on('close', () => handler.onClose?.());
    ws.on('error', () => {});
  }

  /** Messages are handled strictly in order, so two fast prompts cannot race through the state machine. */
  accept(m: any) {
    if (m.type === 'prompt' && m.last === false) { this.handler.onPartial?.(String(m.voicePrompt ?? '')); return; }
    this.queue = this.queue.then(async () => {
      if (m.type === 'setup') await this.handler.onSetup?.(m);
      else if (m.type === 'prompt' && m.last !== false && String(m.voicePrompt ?? '').trim()) await this.handler.onSpeech(String(m.voicePrompt).trim());
      else if (m.type === 'dtmf') await this.handler.onDigit?.(String(m.digit));
      else if (m.type === 'interrupt') { this.speakingUntil = 0; this.handler.onInterrupt?.(m.utteranceUntilInterrupt ?? ''); }
      else if (m.type === 'error') this.log.warn({ description: m.description }, 'conversation relay error');
    }).catch((err) => this.log.error({ err }, 'relay handler failed'));
  }

  private send(m: object) { if (this.ws.readyState === 1 && !this.ended) this.ws.send(JSON.stringify(m)); }

  say(text: string, opts: { interruptible?: boolean } = {}) {
    if (!text || this.ended) return;
    this.speakingUntil = Math.max(clock.ms(), this.speakingUntil) + speechMs(text);
    this.send({ type: 'text', token: text, last: true, ...(opts.interruptible === undefined ? {} : { interruptible: opts.interruptible }) });
  }
  digits(digits: string) { this.send({ type: 'sendDigits', digits }); }
  /** ms until what we have queued has been spoken, estimated from its length. */
  get busyFor() { return Math.max(0, this.speakingUntil - clock.ms()); }

  /** Lets queued speech finish, then gives the call back to Twilio, which asks the action URL what is next. */
  async end(handoff: Record<string, string>) {
    if (this.ended) return;
    // The estimate is of speech, not of the synthesis delay before it, so leave a breath at the end.
    if (this.busyFor) await clock.sleep(this.busyFor + 350);
    this.send({ type: 'end', handoffData: JSON.stringify(handoff) });
    this.ended = true;
  }
}
