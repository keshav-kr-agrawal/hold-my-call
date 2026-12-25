export const INTENTS = ['cancel', 'chase', 'book', 'complain', 'ask_status', 'other'] as const;
export type Intent = (typeof INTENTS)[number];

/** What a business is called until it, or the caller, says its name. */
export const UNNAMED = 'the business';

export interface Identifier { label: string; value: string }

export interface User {
  id: string; phone: string; name: string | null; createdAt: Date;
  spendCapPerDay: number | null; blockedAt: Date | null;
}

export interface Brief {
  id: string; userId: string; intent: Intent;
  /** What the user wants, in their own words: "cancel my broadband". */
  need: string;
  target: string; targetLabel: string;
  identifiers: Identifier[];
  forbidden: string[];
  preferredOutcome: string | null;
  handoffLine: string | null;
  confirmedAt: Date | null;
}

export type Status =
  | 'queued' | 'dialing' | 'in_menu' | 'on_hold' | 'human_detected'
  | 'bridging' | 'connected' | 'completed' | 'failed' | 'abandoned';

export type Outcome =
  | 'connected' | 'no_human' | 'wrong_department' | 'authentication_required' | 'abandoned'
  | 'user_unavailable' | 'hold_limit' | 'closed' | 'voicemail' | 'menu_failed' | 'line_dropped'
  | 'no_answer' | 'refused_by_business' | 'not_allowed' | 'outside_hours' | 'spend_cap' | 'error';

export interface Runtime {
  /** Which kind of moment ended the wait. */
  handoffReason?: 'human' | 'authentication';
  secretAsked?: string;
  wrongDepartment?: boolean;
  holdStartedAt?: string;
  holdLegId?: string;
  heard?: string[];
  steps?: { menu: string; digit: string; label: string }[];
  disclosed?: boolean;
  recordingRefused?: boolean;
  /** Between people: the next one has not been told yet. */
  recordingPaused?: boolean;
  userCallSid?: string;
  targetCallSid?: string;
  handoffId?: string;
  userInRoom?: boolean;
}

export interface Errand {
  id: string; briefId: string; userId: string; status: Status; attempts: number;
  createdAt: Date; startedAt: Date | null; endedAt: Date | null;
  outcome: Outcome | null; outcomeNote: string | null; reference: string | null;
  spendCents: number; token: string; code: string; disputedAt: Date | null;
  runtime: Runtime; metrics: Record<string, number>;
}

export interface Leg {
  id: string; errandId: string; role: 'user' | 'target' | 'bridge'; callSid: string;
  from: string; to: string; direction: 'inbound' | 'outbound';
  startedAt: Date; answeredAt: Date | null; endedAt: Date | null; status: string;
  recordingSid: string | null; recordingUrl: string | null;
}

export interface MenuOption { digit: string; label: string }
export type Speaker = 'line' | 'agent' | 'user' | 'event';
export type HoldKind = 'music' | 'silence' | 'announcement' | 'survey' | 'unknown';
