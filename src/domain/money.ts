import type { Config } from '../config.js';

/** Cents. United States rates from the build context, section 5.9, plus conference and LLM. */
export const RATES = {
  inbound: 0.85, outboundUS: 1.4, relay: 7, recording: 0.25, transcription: 2.7,
  conference: 0.18, stream: 0.44, amd: 0.75, sms: 0.83,
  /** Used for destinations the rate card does not cover, until OUTBOUND_RATES says otherwise. */
  outboundUnknown: 10,
};
/** Cents per token. */
const LLM: Record<string, { in: number; out: number }> = {
  'claude-haiku-5-5': { in: 0.1 / 1e4, out: 0.5 / 1e4 },
  'claude-opus-5-6': { in: 4 / 1e4, out: 20 / 1e4 },
  'claude-sonnet-5-6': { in: 2 / 1e4, out: 10 / 1e4 },
};
export const llmRate = (model: string) => LLM[model] ?? LLM['claude-opus-5-6']!;

export function outboundRate(cfg: Config, to: string): number {
  const hit = Object.entries(cfg.OUTBOUND_RATES)
    .filter(([prefix]) => to.startsWith(prefix))
    .sort((a, b) => b[0].length - a[0].length)[0];
  if (hit) return hit[1] * 100;
  return to.startsWith('+1') ? RATES.outboundUS : RATES.outboundUnknown;
}
/** Twilio bills voice by the started minute. */
export const billedMinutes = (seconds: number): number => Math.ceil(Math.max(0, seconds) / 60);
export const dollars = (cents: number): string => `$${(cents / 100).toFixed(2)}`;
