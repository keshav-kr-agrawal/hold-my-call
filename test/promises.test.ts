import { describe, expect, it } from 'vitest';
import { dueFrom, findPromises, isVoicemail, readAnswer, readPromise } from '../src/brain/promises.js';
import { asErrand, plainHandoffLine } from '../src/domain/words.js';
import { sayDay } from '../src/domain/days.js';

const LA = 'America/Los_Angeles';
// Thursday, December 24, 2026, 3 pm in California.
const said = new Date('2026-12-24T23:00:00Z');
const day = (s: string, zone = LA) => { const d = dueFrom(s, said, zone); return d && sayDay(d, zone); };

describe('when a promise runs out', () => {
  it.each([
    ['the refund will reach you within five working days', 'Thursday, December 31'],
    ['three to five business days', 'Thursday, December 31'],
    ['in 10 days', 'Sunday, January 3'],
    ['within two weeks', 'Thursday, January 7'],
    ['in a couple of days', 'Saturday, December 26'],
    ['within a month', 'Sunday, January 24'],
    ['by tomorrow evening', 'Friday, December 25'],
    ['by the end of the day', 'Thursday, December 24'],
    ['on Monday morning, between eight and twelve', 'Monday, December 28'],
    ['on Thursday morning', 'Thursday, December 31'],
    ['next Tuesday', 'Tuesday, January 5'],
    ['on the last day of this month', 'Thursday, December 31'],
    ['by the end of next week', 'Sunday, January 3'],
    ['by January 5th', 'Tuesday, January 5'],
    ['on the 5th of January', 'Tuesday, January 5'],
    ['by the fifth', 'Tuesday, January 5'],
    ['on the twenty-eighth', 'Monday, December 28'],
    ['within 24 to 48 hours', 'Saturday, December 26'],
  ])('%s: %s', (s, want) => expect(day(s)).toBe(want));
  it.each(['for twelve months', 'every three weeks', 'two weeks ago', 'soon', 'as quickly as we can'])('has no date for "%s"', (s) => expect(day(s)).toBeNull());
  it('ends the day where the customer lives, across a clock change', () => {
    expect(dueFrom('by tomorrow', said, LA)!.toISOString()).toBe('2026-12-26T07:59:59.000Z');
    expect(dueFrom('by tomorrow', new Date('2027-03-13T20:00:00Z'), LA)!.toISOString()).toBe('2027-03-15T06:59:59.000Z');
    expect(dueFrom('by tomorrow', said, 'Asia/Kolkata')!.toISOString()).toBe('2026-12-26T18:29:59.000Z');
  });
});

describe('what counts as a promise', () => {
  it.each([
    'I have raised it with the payments team, and the refund will reach you within five working days.',
    'I have booked an engineer for Thursday morning, between eight and twelve.',
    'Your service will end on the last day of this month, and there is nothing more to pay.',
    "You'll have it by Friday.",
    'It should arrive in three days.',
    'Someone will call you back.',
    "We'll be in touch.",
  ])('yes: %s', (s) => expect(readPromise(s, said, LA)).toBeTruthy());
  it.each([
    'I can offer you twelve months at half price.',
    'Would you like that by Friday?',
    'You will need to send us the form within seven days.',
    'If you pay by Friday, the service will stay on.',
    'Your last bill was two weeks ago.',
    'I will hold for a moment.',
    'Let me see if I can call you back on this line in a second.',
    'It might arrive on Friday.',
    'I will wait for them.',
  ])('no: %s', (s) => expect(readPromise(s, said, LA)).toBeNull());

  it('keeps the words, the name and the day, and counts a repeat once', () => {
    const p = findPromises([
      { at: said, text: 'Hello, you are through to billing, this is Priya. How can I help you today?' },
      { at: said, text: 'Thank you. I can see the payment here. Okay, the refund will reach you within five working days. Your reference number is N W 1.' },
      { at: said, text: 'Yes, it will be with you in five working days.' },
    ], LA);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ quote: 'The refund will reach you within five working days.', who: 'Priya', dated: true });
  });
  it('believes a model only about sentences that were said, and works the date out itself', () => {
    const lines = [{ at: said, text: 'The credit goes on by Friday. Anything else?' }];
    expect(findPromises(lines, LA)).toEqual([]);
    expect(findPromises(lines, LA, ['the credit goes on by Friday'])).toHaveLength(1);
    expect(findPromises(lines, LA, ['We will pay you a thousand dollars tomorrow.', 'Anything else?'])).toEqual([]);
  });
});

it('understands an answer', () => {
  for (const [t, a] of [['Yes, it came on Tuesday', 'yes'], ["No, it hasn't", 'no'], ['not yet', 'no'], ['nothing has arrived', 'no'], ['Hello?', 'hello'], ["I'm driving", 'later'], ['ask me tomorrow', 'later'], ["don't call me about this", 'stop'], ['yeah go on', 'yes'], ['purple', 'unclear']] as const) expect([t, readAnswer(t)]).toEqual([t, a]);
});

it('turns however people write into a sentence a person can say', () => {
  const line = (need: string) => plainHandoffLine({ need, preferredOutcome: null });
  expect(line('I want to know why my bill went up')).toBe('They would like to know why their bill went up.');
  expect(line('Cancel my broadband')).toBe('They would like to cancel their broadband.');
  expect(line('My router keeps dropping')).toBe('They would like to talk about this: their router keeps dropping.');
  expect(line('I need a refund.')).toBe('They would like to get a refund.');
  expect(asErrand('Can you please chase my refund?')).toBe('chase my refund');
  expect(asErrand('BT line fault report')).toBe('BT line fault report');
});

it('never marks a broken promise as kept', () => {
  for (const [t, a] of [
    ["I don't think it arrived", 'no'], ["It wasn't received", 'no'], ["It isn't sorted", 'no'], ["I don't believe it came", 'no'], ['It never came', 'no'], ['Not that I can see', 'no'],
    ['No problem, go ahead', 'yes'], ['no worries, yes', 'yes'], ["I don't know", 'later'], ["I haven't checked", 'later'], ["I'm not sure", 'later'],
  ] as const) expect([t, readAnswer(t)]).toEqual([t, a]);
});
it('tells a voicemail from a person', () => {
  for (const t of ["Hi, you've reached Sam. Leave me a message after the beep.", "Sam can't come to the phone right now."]) expect(isVoicemail(t)).toBe(true);
  for (const t of ['Hello?', 'Yes, go on.', 'What is this about?']) expect(isVoicemail(t)).toBe(false);
});
it('does not take prices, plans and refusals for promises', () => {
  for (const t of ['The engineer will not be able to come this week.', 'Your new price will be $45 a month.', 'It will be forty five dollars a month.', 'I have put you on a 24 month plan.', 'We will give you three months free.', "We won't have it by Friday."]) expect([t, readPromise(t, said, LA)]).toEqual([t, null]);
  for (const t of ['Your refund of $45 will arrive within a week.', 'It will not take longer than five days.', 'The new router will be with you in a month.']) expect([t, !!readPromise(t, said, LA)?.dated]).toEqual([t, true]);
  const twice = [{ at: said, text: 'It will be done within 24 hours.' }, { at: new Date(said.getTime() + 90_000), text: 'So it will be done within 24 hours.' }];
  expect(findPromises(twice, LA)).toHaveLength(1);
});
