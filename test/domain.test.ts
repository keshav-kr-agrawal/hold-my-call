import { breaksRule, mayTell } from '../src/domain/rules.js';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { Vault } from '../src/crypto.js';
import { mayCall, mayRecord, type PolicyFacts } from '../src/domain/policy.js';
import { redact, secretIn } from '../src/domain/secrets.js';
import { canMove } from '../src/domain/state.js';
import { findPhone, localHours, maskPhone, sayPhone } from '../src/domain/phone.js';
import { minutes, toThem, toYou } from '../src/domain/words.js';
import { billedMinutes, outboundRate } from '../src/domain/money.js';
import { HoldListener, type Sound } from '../src/telephony/audio.js';
import { relay, twiml } from '../src/telephony/twiml.js';

const env = { PUBLIC_URL: 'https://x.test/', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', MAIN_NUMBER: '+14155550100', ENCRYPTION_KEY: randomBytes(32).toString('base64'), CONSOLE_PASSWORD: 'long-enough-password' };

describe('configuration', () => {
  it('says what is missing', () => expect(() => loadConfig({ ...env, MAIN_NUMBER: '415 555 0100', CONSOLE_PASSWORD: 'short' })).toThrow(/MAIN_NUMBER[\s\S]*CONSOLE_PASSWORD/));
  it('drops the trailing slash and treats empty as unset', () => expect(loadConfig({ ...env, MOCK_NUMBER: '' })).toMatchObject({ PUBLIC_URL: 'https://x.test', OPEN_DIALING: false }));
});

describe('calling hours', () => {
  const cfg = loadConfig({ ...env, OPEN_DIALING: 'true' });
  const facts = (target: string, at: string): PolicyFacts => ({ target, now: new Date(at), blockedReason: null, userBlocked: false, userActive: 0, totalActive: 0, userSpentCents: 0, userCapCents: 100, totalSpentCents: 0 });
  it.each([
    ['+12125550123', '2027-01-12T15:00:00Z', true],
    ['+12125550123', '2027-01-12T08:00:00Z', false],
    ['+914422334455', '2027-01-12T05:00:00Z', true],
    ['+914422334455', '2027-01-12T20:00:00Z', false],
  ])('%s at %s: %s', async (n, at, ok) => expect((await mayCall(cfg, facts(n, at))).ok).toBe(ok));
  it('knows the local hour', async () => expect(await localHours('+12125550123', new Date('2027-01-12T15:00:00Z'))).toEqual([10]));
  it('never records where told not to', () => {
    expect(mayRecord(loadConfig({ ...env, RECORDING_OFF_PREFIXES: '+49' }), '+4930123456', false)).toBe(false);
    expect(mayRecord(cfg, '+12125550123', true)).toBe(false);
    expect(mayRecord(cfg, '+12125550123', false)).toBe(true);
  });
});

describe('secrets', () => {
  it.each([['What is your date of birth?', 'date of birth'], ['Read me the one-time code', 'one-time code'], ['the last four digits of your card', 'card details'], ['Your social security number', 'government ID number'], ['What is your account number?', null]])('%s', (t, want) => expect(secretIn(t)).toBe(want));
  it('removes card numbers from transcripts and keeps references', () => {
    expect(redact('my card is 4242 4242 4242 4242 ok')).toBe('my card is [card number removed] ok');
    expect(redact('reference 44719')).toBe('reference 44719');
  });
  it('seals and signs', () => {
    const v = new Vault(env.ENCRYPTION_KEY);
    const sealed = v.encrypt('88120034');
    expect(v.decrypt(sealed)).toBe('88120034');
    expect(() => v.decrypt(`${sealed.slice(0, -6)}AAAAAA`)).toThrow();
    expect(v.verify('a', v.sign('a'))).toBe(true);
    expect(v.verify('b', v.sign('a'))).toBe(false);
  });
});

describe('small things', () => {
  it('keeps endings final', () => { expect(canMove('completed', 'dialing')).toBe(false); expect(canMove('on_hold', 'human_detected')).toBe(true); });
  it('turns the user\'s words around', () => { expect(toYou('cancel my broadband')).toBe('cancel your broadband'); expect(toThem('chase the refund they owe me')).toBe('chase the refund they owe them'); });
  it('reads and hides numbers', () => { expect(sayPhone('+14155550100')).toBe('4 1 5, 5 5 5, 0 1 0 0'); expect(maskPhone('+14155550100')).not.toContain('5555'); expect(findPhone('no number here', 'US')).toBeNull(); });
  it('counts time and money', () => {
    expect([40, 61, 95, 119.7, 1500].map(minutes)).toEqual(['40 seconds', '1 minute 1 second', '1 minute 35 seconds', '2 minutes', '25 minutes']);
    expect(billedMinutes(61)).toBe(2);
    const cfg = loadConfig({ ...env, OUTBOUND_RATES: '{"+91":0.05,"+9144":0.04}' });
    expect([outboundRate(cfg, '+12125550123'), outboundRate(cfg, '+914412345'), outboundRate(cfg, '+44201234')]).toEqual([1.4, 4, 10]);
  });
  it('escapes what it puts in TwiML', () => {
    const x = twiml(relay({ socket: 'wss://x/ws', action: 'https://x/a?b=1&c=2', params: { n: '"<&' } }));
    expect(x).toContain('b=1&amp;c=2');
    expect(x).not.toContain('"<&"');
  });
});

describe('hearing music', () => {
  /** Linear sample to mu-law, enough for test signals. */
  const mu = (s: number) => { const sign = s < 0 ? 0x80 : 0; let m = Math.min(32635, Math.abs(s)) + 132; let e = 7; for (let k = 0x4000; !(m & k) && e > 0; k >>= 1) e--; return ~(sign | (e << 4) | ((m >> (e + 3)) & 0xf)) & 0xff; };
  const listenTo = (f: (t: number) => number) => { const got: Sound[] = []; const l = new HoldListener((s) => got.push(s)); for (let k = 0; k < 250; k++) l.feed(Uint8Array.from({ length: 160 }, (_, i) => mu(f((k * 160 + i) / 8000)))); return got; };
  it('separates a tune, talk and nothing', () => {
    expect(listenTo((t) => 6000 * Math.sin(2 * Math.PI * 440 * t))).toEqual(['music']);
    expect(listenTo((t) => (t % 0.25 < 0.15 ? 6000 * Math.sin(2 * Math.PI * 200 * t) : 0))).toEqual(['speech']);
    expect(listenTo(() => 0)).toEqual(['silence']);
  });
});

describe('keeping back what the customer asked to keep back', () => {
  it.each([
    ['Cancel my broadband because I am moving house', ["Don't say I'm moving"], 'Cancel my broadband'],
    ['Cancel my broadband because I am moving house, and ask about a refund', ["Be polite, and don't mention that I am moving"], 'Cancel my broadband, and ask about a refund'],
    ['Cancel my broadband, we move on Friday', ['never tell them I am moving'], 'Cancel my broadband'],
    ['Stop my moving service', ["don't say I'm moving"], null],
    ['Cancel my broadband as soon as possible', ["don't accept any offer"], 'Cancel my broadband as soon as possible'],
    ['Cancel my broadband because it is slow', ["Don't say I'm moving"], 'Cancel my broadband because it is slow'],
  ])('%s, %j', (need, rules, told) => { expect(mayTell(need, rules)).toBe(told); });
  it('also stops a model from saying it', () => {
    expect(breaksRule('They would like to cancel because they have moved.', ["Don't say I'm moving"])).toBe(true);
    expect(breaksRule('They would like to cancel their broadband.', ["Don't say I'm moving"])).toBe(false);
  });
});
