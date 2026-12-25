/**
 * npm run setup:twilio              check the account and show what would change
 * npm run setup:twilio -- --apply   point the numbers at PUBLIC_URL
 */
import twilio from 'twilio';
import { loadConfig } from '../src/config.js';

const apply = process.argv.includes('--apply');
const cfg = loadConfig(process.env);
const client = twilio(cfg.TWILIO_ACCOUNT_SID, cfg.TWILIO_AUTH_TOKEN);
let blocked = false;
const ok = (t: string) => console.log(`  ok    ${t}`);
const bad = (t: string) => { blocked = true; console.log(`  FIX   ${t}`); };

try {
  const account = await client.api.v2010.accounts(cfg.TWILIO_ACCOUNT_SID).fetch();
  if (account.type === 'Trial') bad('This is a trial account. Conversation Relay needs an upgraded one: console.twilio.com, Billing, Upgrade.');
  else ok(`Account is ${account.status}, type ${account.type}`);
} catch (err: any) {
  bad(`Twilio refused the credentials: ${err.message}`);
  process.exit(1);
}

const health = await fetch(`${cfg.PUBLIC_URL}/healthz`).catch(() => null);
if (health?.ok) ok(`${cfg.PUBLIC_URL} is up`); else bad(`${cfg.PUBLIC_URL}/healthz did not answer. Start or deploy the server first.`);

const wanted = [
  { number: cfg.MAIN_NUMBER, voiceUrl: `${cfg.PUBLIC_URL}/twilio/intake`, statusCallback: `${cfg.PUBLIC_URL}/twilio/intake-status` },
  ...(cfg.MOCK_NUMBER ? [{ number: cfg.MOCK_NUMBER, voiceUrl: `${cfg.PUBLIC_URL}/mock/voice`, statusCallback: `${cfg.PUBLIC_URL}/mock/status` }] : []),
];
if (!cfg.MOCK_NUMBER) console.log('  note  MOCK_NUMBER is not set, so there is no practice business to call.');
for (const w of wanted) {
  const [n] = await client.incomingPhoneNumbers.list({ phoneNumber: w.number, limit: 1 });
  if (!n) { bad(`${w.number} is not on this account.`); continue; }
  if (!n.capabilities.voice) { bad(`${w.number} cannot take voice calls.`); continue; }
  if (n.voiceUrl === w.voiceUrl && n.statusCallback === w.statusCallback) { ok(`${w.number} already points here`); continue; }
  console.log(`  ${apply ? 'set   ' : 'would '}${w.number}\n          voice   ${n.voiceUrl || '(none)'}\n               -> ${w.voiceUrl}\n          status  ${n.statusCallback || '(none)'}\n               -> ${w.statusCallback}`);
  if (apply) await client.incomingPhoneNumbers(n.sid).update({ voiceUrl: w.voiceUrl, voiceMethod: 'POST', statusCallback: w.statusCallback, statusCallbackMethod: 'POST', voiceApplicationSid: '' });
}
console.log('\nThis script cannot check one thing: Conversation Relay stays blocked until the Predictive and Generative AI/ML\nfeatures addendum is accepted in the console, under Voice, Settings, General.');
if (!apply) console.log('Nothing was changed. Run again with --apply to change the numbers.');
process.exit(blocked ? 1 : 0);
