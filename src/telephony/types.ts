export interface PlaceCall {
  to: string; from: string;
  /** Twilio fetches TwiML here when the call is answered. */
  url: string;
  statusCallback: string;
  /** Set to run answering machine detection in the background. */
  amdCallback?: string;
  ringSeconds?: number;
  maxSeconds?: number;
}
export interface RecordingFile { status: number; headers: Record<string, string>; body: ReadableStream<Uint8Array> | null }

/** Everything the app asks of the phone network. Twilio implements it, and so does the simulator. */
export interface Telephony {
  placeCall(c: PlaceCall): Promise<{ sid: string }>;
  hangup(callSid: string): Promise<void>;
  callStatus(callSid: string): Promise<string>;
  sendSms(to: string, body: string): Promise<{ sent: boolean; reason?: string }>;
  startRecording(callSid: string, callback: string): Promise<{ sid: string }>;
  /** Paused time is left out of the file. */
  pauseRecording(callSid: string, recordingSid: string, paused: boolean): Promise<void>;
  stopRecording(callSid: string, recordingSid: string): Promise<void>;
  deleteRecording(recordingSid: string): Promise<void>;
  fetchRecording(recordingSid: string, range?: string): Promise<RecordingFile>;
}
