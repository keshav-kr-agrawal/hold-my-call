import type { Identifier, Intent } from '../domain/types.js';
import { findPhone, spokenDigits } from '../domain/phone.js';
import { secretIn } from '../domain/secrets.js';

export interface IntakePatch {
  need?: string; intent?: Intent; target?: string; targetLabel?: string; name?: string;
  identifiers?: Identifier[]; forbidden?: string[]; preferredOutcome?: string;
}
export type IntakeAct = 'provide' | 'affirm' | 'deny' | 'cancel_call' | 'status' | 'same_as_last' | 'new' | 'goodbye' | 'unclear';
export interface IntakeTurn { act: IntakeAct; patch: IntakePatch; secretOffered: string | null }

const INTENT_RES: [Intent, RegExp][] = [
  ['cancel', /\b(cancel|cancell?ation|disconnect|terminate|close (?:my|the|our) account|get rid of|stop my (?:service|subscription|plan))\b/i],
  ['complain', /\b(complain|complaint|fault|faulty|broken|not working|doesn't work|problem with|issue with|report a)\b/i],
  ['book', /\b(book|appointment|schedule|reschedule|reserve|reservation)\b/i],
  ['chase', /\b(chase|chasing|refund|owe me|still waiting|overdue|haven't (?:received|got)|has(?:n't| not) (?:arrived|come)|held (?:my|our)|dispute|overcharged|follow up)\b/i],
  ['ask_status', /\b(status|where is|when will|track|check on|find out|ask (?:about|when|if|whether)|balance|update on)\b/i],
];
export const guessIntent = (text: string): Intent => INTENT_RES.find(([, re]) => re.test(text))?.[0] ?? 'other';

const PRACTICE = /\b(practice|demo|mock|test|sample) (?:line|number|business|call|company)\b|\bnorth ?wind\b|\bthe demo\b/i;
const FORBID = /\b(do not|don't|dont|never|without|must not|mustn't|not to|avoid)\b/i;
const IDENT = /\b((?:account|customer|order|policy|booking|reference|claim|ticket|complaint|consumer|membership|case|invoice)(?: (?:number|id|reference|no))?)\s*(?:is|:|equals|as)?\s*((?=[a-z\- ]*\d)[a-z0-9][a-z0-9\- ]{2,24})/i;
const NAME = /\b(?:my name is|this is|i'm|i am) ([A-Z][a-z]+(?: [A-Z][a-z]+)?)\b/;
const OUTCOME = /\b(?:and )?(?:ask (?:for|about)|i want|get me|try to get|see if (?:i|they) can(?: get)?) (.{3,80})/i;

/** Rules that turn one breath of speech into a brief. Used alone without a model, and as its safety net. */
export function parseIntake(text: string, opts: { country: string; practiceNumber?: string }): IntakeTurn {
  const patch: IntakePatch = {};
  const t = text.trim();
  const lower = t.toLowerCase().replace(/[.!?,]+$/g, '');

  const short = lower.split(/\s+/).length <= 9;
  if (/\b(cancel|stop|end|kill|abort|hang up)\b.*\b(the call|my call|that call|the errand|it|calling)\b/.test(lower) && short) return { act: 'cancel_call', patch, secretOffered: null };
  if (/^(cancel|stop|abort)$/.test(lower)) return { act: 'cancel_call', patch, secretOffered: null };
  if (short && /\b(status|how long|any (?:news|update)|what's happening|how is it going)\b/.test(lower) && !/\border|refund|claim|application\b/.test(lower)) return { act: 'status', patch, secretOffered: null };
  if (short && /\b(same as (?:last|before)|same (?:one|thing|call)|same again|last time)\b/.test(lower)) return { act: 'same_as_last', patch, secretOffered: null };
  if (/^(something |a )?new( one| call| errand)?$/.test(lower)) return { act: 'new', patch, secretOffered: null };
  if (short && /\b(goodbye|bye|never ?mind|forget it)\b/.test(lower)) return { act: 'goodbye', patch, secretOffered: null };

  const target = findPhone(t.replace(IDENT, ' '), opts.country);
  if (PRACTICE.test(t) && opts.practiceNumber) { patch.target = opts.practiceNumber; patch.targetLabel = 'Northwind Broadband'; }
  else if (target) patch.target = target;

  if (!target || t.length < 60) {
    if (/^(yes|yeah|yep|yup|correct|right|that's right|that is right|go ahead|go|sure|ok|okay|perfect|confirm(?:ed)?|please do|do it|sounds good|haan|ji)\b/.test(lower) && short && !patch.target) return { act: 'affirm', patch, secretOffered: null };
    if (/^(no|nope|nah|wrong|not quite|that's wrong|change)\b/.test(lower)) {
      const rest = t.replace(/^\W*(no|nope|nah|wrong|not quite|that's wrong|change( it)?)\W*/i, '');
      if (rest.split(/\s+/).filter(Boolean).length < 3) return { act: 'deny', patch, secretOffered: null };
    }
  }

  const name = NAME.exec(t);
  if (name && !/^(Calling|Trying|Looking|Having|Not|Just)$/.test(name[1]!.split(' ')[0]!)) patch.name = name[1]!;

  const need: string[] = [];
  let secret: string | null = null;
  const clauses = t.replace(/\b(\d)[,.]\s*(?=\d)/g, '$1 ').split(/[,.;!?]+|\band (?=(?:do not|don't|never|ask|my|please))|\bbut (?=(?:do not|don't|never))/i);
  for (const raw of clauses) {
    let c = raw.trim().replace(/^(?:hi|hello|hey|so|um+|uh+|well|okay|ok|please|yes|yeah|no|and|also|actually)\b[\s,]*/gi, '').trim();
    if (!c) continue;
    const s = secretIn(c);
    if (FORBID.test(c)) { (patch.forbidden ??= []).push(c.replace(/^.*?\b(?=(?:do not|don't|dont|never|without|must not|mustn't|not to|avoid)\b)/i, '').trim()); continue; }
    if (s) { if (/\d{3}/.test(spokenDigits(c)) || /\bis\b/i.test(c)) secret ??= s; continue; }
    const id = IDENT.exec(spokenDigits(c));
    if (id) {
      (patch.identifiers ??= []).push({ label: id[1]!.toLowerCase(), value: id[2]!.trim().toUpperCase().replace(/\s+/g, '') });
      c = spokenDigits(c).replace(id[0], '').replace(/\b(my|the)\s*$/i, '').trim();
      if (c.split(/\s+/).length < 3) continue;
    }
    if (name && c.includes(name[0])) { c = c.replace(name[0], '').trim(); if (!c) continue; }
    const numberInClause = findPhone(c, opts.country) || PRACTICE.test(c);
    if (numberInClause) {
      c = spokenDigits(c)
        .replace(/\+?\d[\d\s\-()]{6,}/g, ' ')
        .replace(new RegExp(PRACTICE.source, 'gi'), ' ')
        .replace(/\b(?:and )?(?:please )?(?:can you |could you )?(?:call|dial|ring|phone)(?: up)?(?: this| the| them| my)?(?: number| on| at)?\b/gi, ' ')
        .replace(/\b(?:the |this |their )?(?:phone )?number(?: is)?\b/gi, ' ')
        .replace(/\s+/g, ' ').trim()
        .replace(/(?:\s*\b(?:the|on|at|is|it's|to|and|with|by|a))+$/i, '').trim();
      if (c.split(/\s+/).filter(Boolean).length < 2) continue;
    }
    const o = OUTCOME.exec(c);
    if (o && need.length) { patch.preferredOutcome ??= o[1]!.trim(); continue; }
    need.push(c);
  }
  const needText = need.join(', ')
    .replace(/^(?:i (?:need|want|would like|'d like)(?: you)? to|i'd like(?: you)? to|(?:can|could) you(?: please)?|please|to|help me)\s+/i, '')
    .replace(/^(?:i (?:need|want|would like)(?: you)? to|and)\s+/i, '').trim();
  if (needText.split(/\s+/).length >= 2) { patch.need = needText.replace(/^[A-Z](?=[a-z]+\b)/, (c) => c.toLowerCase()); patch.intent = guessIntent(needText); }

  const act: IntakeAct = Object.keys(patch).length || secret ? 'provide' : 'unclear';
  return { act, patch, secretOffered: secret };
}
