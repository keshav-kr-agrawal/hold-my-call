import type { Outcome, Status } from './types.js';

/** The only place an errand's status may change direction. Everything else asks this table. */
const NEXT: Record<Status, readonly Status[]> = {
  queued: ['dialing', 'failed', 'abandoned'],
  dialing: ['in_menu', 'on_hold', 'human_detected', 'failed', 'abandoned'],
  // back to dialing: the line dropped and we redial. straight to bridging: a machine asked for a secret.
  in_menu: ['on_hold', 'human_detected', 'bridging', 'dialing', 'failed', 'abandoned'],
  on_hold: ['in_menu', 'human_detected', 'bridging', 'dialing', 'failed', 'abandoned'],
  // back to on_hold: it was a recording after all, or the representative transferred us.
  human_detected: ['bridging', 'on_hold', 'completed', 'failed', 'abandoned'],
  bridging: ['connected', 'human_detected', 'on_hold', 'completed', 'failed', 'abandoned'],
  connected: ['completed', 'failed', 'abandoned'],
  completed: [], failed: [], abandoned: [],
};

export const isOver = (s: Status): boolean => NEXT[s].length === 0;
export const canMove = (from: Status, to: Status): boolean => NEXT[from].includes(to);

export class BadTransition extends Error {
  constructor(from: Status, to: Status) { super(`errand cannot go from ${from} to ${to}`); }
}

/** Which final status an outcome belongs to. */
export function finalStatus(outcome: Outcome): 'completed' | 'failed' | 'abandoned' {
  if (outcome === 'abandoned') return 'abandoned';
  const reachedAPerson: Outcome[] = ['connected', 'wrong_department', 'authentication_required', 'user_unavailable', 'not_heard', 'refused_by_business'];
  return reachedAPerson.includes(outcome) ? 'completed' : 'failed';
}

export const OUTCOME_TEXT: Record<Outcome, string> = {
  connected: 'You spoke to a person',
  no_human: 'No person on this line',
  wrong_department: 'Reached the wrong department',
  authentication_required: 'They needed something only you know',
  abandoned: 'Call stopped',
  user_unavailable: 'A person answered, but you could not be reached',
  not_heard: 'You were joined, but they did not hear you',
  hold_limit: 'Hold went past the limit',
  closed: 'They were closed',
  voicemail: 'Only voicemail answered',
  menu_failed: 'The menu could not be worked',
  line_dropped: 'The line dropped',
  no_answer: 'Nobody picked up',
  refused_by_business: 'They do not take calls from assistants',
  not_allowed: 'This number cannot be called',
  outside_hours: 'Outside calling hours there',
  spend_cap: 'Daily spending limit reached',
  error: 'Something went wrong on our side',
};
