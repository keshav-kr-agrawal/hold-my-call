import twilio from 'twilio';
import type { Config } from '../config.js';
import type { PlaceCall, RecordingFile, Telephony } from './types.js';

export class TwilioTelephony implements Telephony {
  private client;
  constructor(private cfg: Config) {
    this.client = twilio(cfg.TWILIO_ACCOUNT_SID, cfg.TWILIO_AUTH_TOKEN);
  }
  async placeCall(c: PlaceCall) {
    const call = await this.client.calls.create({
      to: c.to, from: c.from, url: c.url, method: 'POST',
      statusCallback: c.statusCallback, statusCallbackMethod: 'POST',
      statusCallbackEvent: ['ringing', 'answered', 'completed'],
      timeout: c.ringSeconds ?? 45,
      ...(c.maxSeconds ? { timeLimit: c.maxSeconds } : {}),
      ...(c.amdCallback ? { machineDetection: 'Enable', asyncAmd: 'true', asyncAmdStatusCallback: c.amdCallback, machineDetectionTimeout: 10 } : {}),
    });
    return { sid: call.sid };
  }
  async hangup(sid: string) {
    try { await this.client.calls(sid).update({ status: 'completed' }); }
    catch (err: any) { if (err?.code !== 21220 && err?.status !== 404) throw err; } // already over
  }
  async callStatus(sid: string) {
    try { return (await this.client.calls(sid).fetch()).status as string; }
    catch (err: any) { if (err?.status === 404) return 'completed'; throw err; }
  }
  async sendSms(to: string, body: string) {
    try { await this.client.messages.create({ to, from: this.cfg.MAIN_NUMBER, body }); return { sent: true }; }
    // Expected on US numbers until A2P 10DLC registration is done. The call never depends on it.
    catch (err: any) { return { sent: false, reason: `${err?.code ?? ''} ${err?.message ?? err}`.trim() }; }
  }
  async startRecording(callSid: string, callback: string) {
    const r = await this.client.calls(callSid).recordings.create({
      recordingChannels: 'dual', recordingStatusCallback: callback, recordingStatusCallbackEvent: ['completed'],
    });
    return { sid: r.sid };
  }
  async pauseRecording(callSid: string, recordingSid: string, paused: boolean) {
    await this.client.calls(callSid).recordings(recordingSid).update(paused ? { status: 'paused', pauseBehavior: 'skip' } : { status: 'in-progress' });
  }
  async stopRecording(callSid: string, recordingSid: string) {
    await this.client.calls(callSid).recordings(recordingSid).update({ status: 'stopped' });
  }
  async deleteRecording(sid: string) {
    try { await this.client.recordings(sid).remove(); }
    catch (err: any) { if (err?.status !== 404) throw err; }
  }
  async fetchRecording(sid: string, range?: string): Promise<RecordingFile> {
    const auth = Buffer.from(`${this.cfg.TWILIO_ACCOUNT_SID}:${this.cfg.TWILIO_AUTH_TOKEN}`).toString('base64');
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${this.cfg.TWILIO_ACCOUNT_SID}/Recordings/${encodeURIComponent(sid)}.mp3`, {
      headers: { authorization: `Basic ${auth}`, ...(range ? { range } : {}) },
    });
    const headers: Record<string, string> = {};
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const v = r.headers.get(h); if (v) headers[h] = v;
    }
    return { status: r.status, headers, body: r.body };
  }
}

/** Twilio signs webhooks and the relay's WebSocket handshake the same way. */
export function signedByTwilio(authToken: string, signature: string | undefined, url: string, params: Record<string, string>): boolean {
  if (!signature) return false;
  return twilio.validateRequest(authToken, signature, url, params);
}
