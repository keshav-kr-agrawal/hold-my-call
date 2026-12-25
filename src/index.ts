import { loadConfig } from './config.js';
import { openDb } from './db/index.js';
import { TwilioTelephony } from './telephony/twilio.js';
import { buildApp } from './web/server.js';

const cfg = (() => {
  try { return loadConfig(process.env); }
  catch (err) { console.error((err as Error).message); process.exit(1); }
})();
const db = await openDb({ url: cfg.DATABASE_URL, dataDir: cfg.DATA_DIR });
const { app, sb } = await buildApp({ cfg, db, phone: new TwilioTelephony(cfg) });

await app.listen({ port: cfg.PORT, host: '0.0.0.0' });
if (!cfg.ANTHROPIC_API_KEY) app.log.warn('ANTHROPIC_API_KEY is not set: running on rules alone');
if (!cfg.DATABASE_URL) app.log.warn(`DATABASE_URL is not set: using the embedded database in ${cfg.DATA_DIR}`);
await sb.recover();
const ticking = setInterval(() => sb.background(sb.tick()), 60_000);

let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, async () => {
  if (closing) return;
  closing = true;
  clearInterval(ticking);
  setTimeout(() => process.exit(1), 10_000).unref();
  await app.close();
  await Promise.race([sb.settle(), new Promise((r) => setTimeout(r, 7_000))]);
  await db.close();
  process.exit(0);
});
