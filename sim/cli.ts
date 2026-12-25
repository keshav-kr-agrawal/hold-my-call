/**
 * npm run sim                 play the demo calls and print them
 * npm run sim -- --serve      then keep the site up, to read the reports and the console
 * npm run sim -- --speed 4    slower, to watch it (default 20 times real time)
 */
import { parseArgs } from 'node:util';
import { clock } from '../src/clock.js';
import { clockTime } from '../src/domain/words.js';
import { dollars } from '../src/domain/money.js';
import { Actor, Business, USER, makeWorld } from './world.js';

const { values: args } = parseArgs({ options: { serve: { type: 'boolean', default: false }, speed: { type: 'string', default: '20' }, port: { type: 'string', default: '3000' } } });
const SHOP = '+12125550123';
const customer = (opening = 'Hi, I want to cancel my broadband please.') => new Actor([
  { when: /connecting you now/i, say: 'Hello, are you there?', times: 3 },
  { when: /thanks for joining|how can i help/i, say: opening },
  { when: /postcode/i, say: 'It is 94110.' },
  { when: /half price/i, say: 'No thanks, please go ahead with the cancellation.' },
  { when: /anything else/i, say: 'No, that is all, goodbye.' },
]);
const SCENES: { title: string; says: string; setup?(w: Awaited<ReturnType<typeof makeWorld>>): void }[] = [
  { title: 'A menu, a hold, a person, and you', says: "Cancel my broadband, ask about the retention offer, don't accept anything, and call the practice line." },
  { title: 'The same call again: the menu path is remembered', says: 'Cancel my broadband, and call the practice line.' },
  { title: 'They ask for something only you should give', says: 'Chase my refund for a billing dispute, and call the practice line.', setup(w) { w.net.book[USER] = { answer: customer('Hi, I am still waiting for a refund from last month.'), ringMs: 20_000 }; } },
  {
    title: 'You do not pick up', says: 'Complain about a faulty kettle, order number 4471, call 212 555 0123.',
    setup(w) {
      w.net.book[USER] = { fails: 'no-answer' };
      w.net.book[SHOP] = { answer: new Business(async (b) => {
        await b.say('Thank you for calling Acme Appliances.', 'For orders, press 1.', 'To report a problem with a product, press 2.');
        await b.key();
        await b.say('Please hold for the next available agent.');
        await b.wait(45_000);
        await b.say('Hello, Acme Appliances, this is Dana speaking. How can I help you?');
        await b.hears(/direct number/);
        await b.say('Sure, they can ring me back on 212 555 0177, and the ticket number is 44718.');
        await b.hears(/Goodbye/); await b.wait(1_000);
      }) };
    },
  },
];

const w = await makeWorld({ scale: Number(args.speed), port: args.serve ? Number(args.port) : 0, env: { ALLOWED_TARGETS: SHOP, CALL_WINDOW_START: '0', CALL_WINDOW_END: '24', LOG_LEVEL: 'silent' } });
const colour = { line: 36, agent: 33, user: 32, event: 90 } as Record<string, number>;
console.log('No phone, no Twilio and no model: this is the real app talking to a pretend phone network.\nIt shows the logic. It cannot show speech recognition, call quality or a real call centre.\n');

for (const [i, scene] of SCENES.entries()) {
  w.net.book[USER] = { answer: customer() };
  scene.setup?.(w);
  console.log(`\x1b[1m${i + 1}. ${scene.title}\x1b[0m\n   You: "${scene.says}"`);
  await w.call(USER, new Actor([{ when: /in one breath/i, say: scene.says }, { when: /something new/i, say: 'Something new.' }, { when: /go ahead\?/, say: 'Yes, go ahead.' }, { when: /dialling now/, hangup: true }]));
  const run = await w.until('the errand', async () => (await w.repo.openErrands())[0]);
  let shown = 0;
  await w.until('the call to end', async () => {
    const lines = await w.repo.transcript(run.id);
    for (const l of lines.slice(shown)) console.log(`   ${clockTime((l.at.getTime() - run.createdAt.getTime()) / 1000).padStart(5)}  \x1b[${colour[l.speaker]}m${l.speaker.padEnd(5)}  ${l.text}\x1b[0m`);
    shown = lines.length;
    return (await w.repo.errand(run.id))!.endedAt;
  }, 600_000);
  await w.sb.settle();
  await w.until('the hang-ups', async () => (await w.repo.legs(run.id)).every((l) => l.endedAt || l.role === 'user'));
  await clock.sleep(5_000);
  await w.sb.settle();
  const e = (await w.repo.errand(run.id))!;
  const r = (await w.repo.report(run.id))!;
  console.log(`   \x1b[1mReport:\x1b[0m ${r.summary}\n   Hold ${clockTime(r.hold_seconds)}, cost ${dollars(e.spendCents)} at list prices\n`);
  if (args.serve) console.log(`   http://localhost:${args.port}/r/${e.token}\n`);
}
if (w.net.problems.length) { console.error('Twilio would have complained:', w.net.problems); process.exitCode = 1; }
if (args.serve) console.log(`Console: http://localhost:${args.port}/console  user "operator", password "simulator-only". Press Ctrl+C to stop.`);
else { await w.close(); process.exit(); }
