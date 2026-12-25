type Attrs = Record<string, string | number | boolean | undefined>;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * A four-line builder instead of the SDK's: the SDK (6.4) emits `speechtimeout` and types
 * `reportInputDuringAgentSpeech` as a boolean, and neither matches the documented attribute.
 */
export function el(name: string, attrs: Attrs = {}, ...children: (string | Raw)[]): Raw {
  const a = Object.entries(attrs).filter(([, v]) => v !== undefined).map(([k, v]) => ` ${k}="${esc(String(v))}"`).join('');
  const body = children.map((c) => (c instanceof Raw ? c.xml : esc(c))).join('');
  return new Raw(body ? `<${name}${a}>${body}</${name}>` : `<${name}${a}/>`);
}
class Raw { constructor(public xml: string) {} }
export const twiml = (...children: Raw[]): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Response>${children.map((c) => c.xml).join('')}</Response>`;

export interface RelayOptions {
  socket: string; action: string; params: Record<string, string>;
  greeting?: string; hints?: string[]; voiceProvider?: string; voice?: string;
  dtmf?: boolean; partials?: boolean; interruptible?: 'none' | 'dtmf' | 'speech' | 'any'; speechTimeout?: number; turnDetection?: boolean;
}

export function relay(o: RelayOptions): Raw {
  return el('Connect', { action: o.action, method: 'POST' },
    el('ConversationRelay', {
      url: o.socket,
      welcomeGreeting: o.greeting,
      language: 'en-US',
      ttsProvider: o.voiceProvider, voice: o.voice,
      // Defaults to none, which would make the agent deaf while it is speaking to a menu.
      reportInputDuringAgentSpeech: 'any',
      interruptible: o.interruptible ?? 'any',
      dtmfDetection: o.dtmf ?? false,
      partialPrompts: o.partials,
      speechTimeout: o.speechTimeout,
      turnDetection: o.turnDetection,
      deepgramSmartFormat: true,
      applicationReconnect: true,
      hints: o.hints?.length ? o.hints.map((h) => h.replace(/,/g, ' ')).join(',') : undefined,
    }, ...Object.entries(o.params).map(([name, value]) => el('Parameter', { name, value }))));
}

export function room(o: { name: string; label: string; statusCallback: string; action?: string }): Raw {
  return el('Dial', { action: o.action, method: o.action ? 'POST' : undefined },
    el('Conference', {
      participantLabel: o.label, beep: false, waitUrl: '',
      startConferenceOnEnter: true, endConferenceOnExit: true, maxParticipants: 2, jitterBufferSize: 'small',
      statusCallback: o.statusCallback, statusCallbackEvent: 'start end join leave', statusCallbackMethod: 'POST',
    }, o.name));
}
