import { describe, expect, it } from 'vitest';
import { businessName, findReference, listen, parseOptions, identifierAsked, REP, type ListenContext } from '../src/brain/listen.js';
import { chooseByRules, chooseFallback, recall } from '../src/brain/menu.js';
import { parseIntake } from '../src/brain/intake.js';
import { safeToSay } from '../src/brain/llm.js';
import type { Brief } from '../src/domain/types.js';

const ctx = (o: Partial<ListenContext> = {}): ListenContext => ({ onHold: true, heardBefore: [], probing: false, quietFor: 10, ...o });
const kind = (t: string, o: Partial<ListenContext> = {}) => listen(t, ctx(o)).kind;

describe('reading menus', () => {
  it.each([
    ['For sales, press 1. For billing, press 2.', [['1', 'sales'], ['2', 'billing']]],
    ['Press 1 for sales, press 2 for support, or press 0 to speak to an operator.', [['1', 'sales'], ['2', 'support'], ['0', 'speak to an operator']]],
    ['If you would like to report a fault, please press three.', [['3', 'report a fault']]],
    ['To return to the main menu, press star.', [['*', 'return to the main menu']]],
    ['For Spanish, press the pound key.', [['#', 'Spanish']]],
    ['Thank you for calling. Your call is important to us.', []],
  ])('%s', (text, want) => expect(parseOptions(text).map((o) => [o.digit, o.label])).toEqual(want));
});

describe('telling people from recordings', () => {
  it.each([
    'Hello, this is Maya, how can I help?',
    'Good morning, you are speaking with Tom. How may I help you today?',
    'Thanks for holding, this is Priya in billing. Can I take your name?',
    'Hi, sorry about the wait. What can I do for you?',
    'Acme support, Dana speaking.',
    'Good afternoon, thank you for calling Acme, my name is Raj, how may I assist you?',
  ])('person: %s', (t) => expect(kind(t)).toBe('human'));
  it.each([
    'Thank you for your patience. Your call is important to us and will be answered in the order it was received.',
    'All of our agents are currently assisting other customers. Please continue to hold.',
    'Did you know you can manage your account on our website?',
    'You are now number three in the queue.',
    'We are experiencing higher than normal call volumes. Your estimated wait time is ten minutes.',
    'Hello and welcome to Acme. Calls may be recorded for training and quality purposes.',
    'Please hold while we connect you to the next available advisor.',
    'Hi, I am your virtual assistant. In a few words, tell me why you are calling.',
  ])('recording: %s', (t) => expect(['human', 'maybe_human']).not.toContain(kind(t)));
  it('is unsure about a bare hello, until it has asked', () => {
    expect(kind('Hello?')).toBe('maybe_human');
    expect(kind('Yes, hello, I am here.', { probing: true })).toBe('human');
  });
  it('does not fall for the same line twice', () => {
    const line = 'Hello, this is Acme, we will be with you shortly.';
    expect(listen(line, ctx({ heardBefore: [line] })).human).toBeLessThan(0.3);
  });
  it('knows a survey, a closed office, a voicemail and a request for secrets', () => {
    expect(kind('To take part in a short survey after this call, press 1.')).toBe('survey');
    expect(kind('Our office is now closed.')).toBe('closed');
    expect(kind('Please leave a message after the tone.')).toBe('voicemail');
    expect(kind('Please enter your date of birth, followed by pound.')).toBe('asks_secret');
    expect(kind('Please enter your account number followed by the pound key.')).toBe('asks_identifier');
    expect(identifierAsked('Can I have your order number please?')).toBe('order number');
  });
  it('hears what representatives say', () => {
    expect(REP.refusesAssistants.test("We don't speak to robots.")).toBe(true);
    expect(REP.refusesAssistants.test("Don't call that number, call this one.")).toBe(false);
    expect(REP.transfers.test("Let me transfer you to billing.")).toBe(true);
    expect(REP.wrongDepartment.test('You have the wrong department.')).toBe(true);
    expect(REP.refusesRecording.test("I don't consent to being recorded.")).toBe(true);
  });
});

it.each([['Thank you for calling Acme Appliances.', 'Acme Appliances'], ['Welcome to the Bank of Ohio. Calls may be recorded.', 'Bank of Ohio'], ['Thank you for calling. Please hold.', null], ['Hello, Acme Appliances, this is Dana speaking. How can I help you?', 'Acme Appliances'], ['Good morning, Acme Appliances, how can I help?', 'Acme Appliances'], ['Hello, this is Dana, how can I help you?', null], ['Hello, Dana speaking.', null], ['Hi, How can I help?', null]])('learns a name: %s', (t, n) => expect(businessName(t)).toBe(n));

describe('choosing a key', () => {
  const main = parseOptions('For sales and new customers, press 1. For billing and payments, press 2. To report a fault, press 3. To change or cancel your service, press 4. To hear these options again, press 9.');
  it.each([
    [{ intent: 'cancel', need: 'cancel my broadband' }, '4'],
    [{ intent: 'chase', need: 'chase the refund I am owed' }, '2'],
    [{ intent: 'complain', need: 'report that my internet is not working' }, '3'],
  ] as const)('%o', (b, digit) => expect(chooseByRules(main, { ...b, preferredOutcome: null }, new Set())!.digit).toBe(digit));
  it('falls back to a person, then zero', () => {
    const o = parseOptions('For opening hours, press 1. For all other enquiries, press 5.');
    expect(chooseFallback(o, new Set())!.digit).toBe('5');
    expect(chooseFallback(o, new Set(['5']))!.digit).toBe('0');
  });
  it('remembers a menu it has seen, but not a different one', () => {
    const learned = [{ transcript: 'For sales press 1. For support press 2.', digit: '2', label: 'support' }];
    expect(recall('For sales, press 1. For support, press 2.', learned, new Set())!.digit).toBe('2');
    expect(recall('To check your balance, press 1.', learned, new Set())).toBeNull();
  });
});

describe('the reference number', () => {
  it.each([
    [['Your reference number is N W 4 4 7 1 9.'], 'NW44719'],
    [['The confirmation code is NW44719, have a good day.'], 'NW44719'],
    [['Your ticket number is four four seven one eight.'], '44718'],
    [['Your cancellation reference is N W 9 7 4 6 4. Is there anything else?'], 'NW97464'],
    [['I can help you with that.', 'It is ten past two.'], null],
  ])('%j', (lines, want) => expect(findReference(lines)).toBe(want));
});

describe('taking the brief', () => {
  const read = (t: string) => parseIntake(t, { country: 'US', practiceNumber: '+14155550199' });
  it('gets everything from one breath', () => {
    const r = read("Hi, cancel my broadband, account number 8812 0034, don't accept an upgrade, call 212 555 0123.");
    expect(r.patch).toMatchObject({ need: 'cancel my broadband', intent: 'cancel', target: '+12125550123', identifiers: [{ label: 'account number', value: '88120034' }], forbidden: ["don't accept an upgrade"] });
  });
  it('hears digits spoken as words', () => expect(read('Chase my refund, call two one two, five five five, oh one two three.').patch.target).toBe('+12125550123'));
  it('knows the practice line by name', () => expect(read('Cancel my broadband on the practice line').patch).toMatchObject({ target: '+14155550199', targetLabel: 'Northwind Broadband', need: 'cancel my broadband' }));
  it('does not keep a secret it is offered', () => {
    const r = read('Cancel my card, my date of birth is 4 May 1990, call 212 555 0123');
    expect(r.secretOffered).toBe('date of birth');
    expect(JSON.stringify(r.patch)).not.toContain('1990');
  });
  it.each([['yes', 'affirm'], ['No.', 'deny'], ['cancel the call', 'cancel_call'], ["what's happening", 'status'], ['same as last time', 'same_as_last'], ['something new', 'new'], ['goodbye', 'goodbye'], ['hmm', 'unclear']])('%s: %s', (t, act) => expect(read(t).act).toBe(act));
});

describe('what a model may say to a business', () => {
  const b = { identifiers: [{ label: 'account', value: '88120034' }], forbidden: [] as string[] } as Partial<Brief> as Brief;
  it.each([
    ['They would like to cancel their broadband.', true],
    ['The account number is 8812 0034.', true],
    ['The account number is 5512 9934.', false],
    ['We accept the offer.', false],
    ['I am the account holder.', false],
  ])('%s: %s', (line, ok) => expect(safeToSay(line, b)).toBe(ok));
});
