import { z } from 'zod';

const bool = (fallback: boolean) =>
  z.enum(['true', 'false']).optional().transform((v) => (v === undefined ? fallback : v === 'true'));
const list = z.string().default('').transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean));
const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/, 'must be E.164, for example +14155550100');

const schema = z.object({
  PORT: z.coerce.number().default(3000),
  /** Public https origin Twilio can reach, without a trailing slash. */
  PUBLIC_URL: z.string().url().transform((s) => s.replace(/\/+$/, '')),
  DATABASE_URL: z.string().optional(),
  /** Where the embedded database lives when DATABASE_URL is not set. */
  DATA_DIR: z.string().default('.data'),

  TWILIO_ACCOUNT_SID: z.string().min(1),
  TWILIO_AUTH_TOKEN: z.string().min(1),
  /** The number people call. Also the caller ID on every outbound leg. */
  MAIN_NUMBER: e164,
  /** The number that answers as Northwind Broadband, the practice business. */
  MOCK_NUMBER: e164.optional(),

  /** 32 random bytes, base64. Encrypts account identifiers and signs internal links. */
  ENCRYPTION_KEY: z.string().refine((s) => Buffer.from(s, 'base64').length === 32, 'must be 32 bytes, base64 encoded'),
  CONSOLE_USER: z.string().default('operator'),
  CONSOLE_PASSWORD: z.string().min(10, 'must be at least 10 characters'),

  ANTHROPIC_API_KEY: z.string().optional(),
  MODEL_FAST: z.string().default('claude-haiku-5-5'),
  MODEL_STRONG: z.string().default('claude-opus-5-6'),

  /** false: only the practice line and ALLOWED_TARGETS can be dialled. */
  OPEN_DIALING: bool(false),
  ALLOWED_TARGETS: list,
  DEFAULT_COUNTRY: z.string().length(2).default('US'),
  CALL_WINDOW_START: z.coerce.number().min(0).max(23).default(8),
  CALL_WINDOW_END: z.coerce.number().min(1).max(24).default(21),

  MAX_HOLD_MINUTES: z.coerce.number().default(30),
  MAX_ATTEMPTS: z.coerce.number().int().min(1).max(5).default(2),
  USER_DAILY_CAP_CENTS: z.coerce.number().default(600),
  GLOBAL_DAILY_CAP_CENTS: z.coerce.number().default(1500),
  MAX_CONCURRENT_CALLS: z.coerce.number().default(3),
  /** Per-minute dollar rates by dial prefix, as JSON. Anything unlisted uses a cautious default. */
  OUTBOUND_RATES: z.string().default('{}').transform((s) => z.record(z.string(), z.number()).parse(JSON.parse(s))),

  RECORDING: bool(true),
  /** Dial prefixes where the target leg must never be recorded. */
  RECORDING_OFF_PREFIXES: list,
  RETENTION_DAYS: z.coerce.number().default(30),
  SMS: bool(true),
  /** Ring people on the day something was promised to them, to ask whether it happened. */
  CHECK_BACK: bool(true),
  /** On the practice line the day comes this many seconds after the call, so one try shows everything. 0 waits for the real day. */
  PRACTICE_CHECK_SECONDS: z.coerce.number().min(0).default(45),
  /** Fork the hold audio to tell music from silence. See docs/ARCHITECTURE.md before enabling. */
  HOLD_AUDIO: bool(false),

  AGENT_VOICE_PROVIDER: z.string().optional(),
  AGENT_VOICE: z.string().optional(),
  SAY_VOICE: z.string().default('Polly.Joanna-Neural'),
  MOCK_HOLD_SECONDS: z.coerce.number().default(75),
  /** Set to a real phone and the practice line rings it instead of the simulated representative. */
  MOCK_REP_NUMBER: e164.optional(),
  /** Named on the privacy and terms pages. */
  OPERATOR_NAME: z.string().optional(),
  CONTACT_EMAIL: z.email().optional(),
  /** Set by Fly.io itself. Only there can its header with the visitor's address be believed. */
  FLY_APP_NAME: z.string().optional(),
  LOG_LEVEL: z.string().default('info'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined>): Config {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ''));
  const parsed = schema.safeParse(cleaned);
  if (parsed.success) return parsed.data;
  const lines = parsed.error.issues.map((i) => `  ${i.path.join('.') || 'config'}: ${i.message}`);
  throw new Error(`Configuration is incomplete. Copy .env.example to .env and fix:\n${lines.join('\n')}`);
}

/** Milliseconds. Gathered here because these numbers are the product. */
export const TIMING = {
  menuSettle: 900,        // quiet after the last option before pressing a key we are sure of
  menuSettleUnsure: 2_600, // nothing fits yet: a slow menu may still be about to say it
  menuSilence: 8_000,     // nothing heard after a keypress: treat it as the hold queue
  dialSilence: 15_000,    // answered but nothing said
  probeWait: 4_500,       // how long a possible human gets to answer "is someone there?"
  keepRepWarm: 9_000,     // never leave a representative in silence longer than this
  userRing: 25_000,
  userJoinGrace: 20_000,  // answered, but not in the room yet
  callbackWait: 12_000,
  holdSms: 5 * 60_000,
  silenceReprompt: 9_000,
  modelTimeout: 2_500,    // a slow model must not cost us the representative
} as const;
