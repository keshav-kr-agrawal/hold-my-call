import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { randomBytes } from 'node:crypto';
import { Brain } from '../src/brain/llm.js';
import { loadConfig } from '../src/config.js';
import type { Brief } from '../src/domain/types.js';
import { parseOptions } from '../src/brain/listen.js';
import { USER, ask, finished, user, withWorld } from './helpers.js';

const cfg = loadConfig({ PUBLIC_URL: 'https://x.test', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', MAIN_NUMBER: '+14155550100', ENCRYPTION_KEY: randomBytes(32).toString('base64'), CONSOLE_PASSWORD: 'long-enough-password' });
const brief = { need: 'cancel my plan', intent: 'cancel', targetLabel: 'Acme', identifiers: [], forbidden: [], preferredOutcome: null } as unknown as Brief;
let server: Server | null = null;
afterEach(() => { server?.closeAllConnections(); server?.close(); server = null; });

/** Stands in for api.anthropic.com. `answer` returns the model's text, or a status code, or nothing at all. */
async function fake(answer: (body: any) => { text?: string; stop?: string; status?: number } | null) {
  const asked: any[] = [];
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; }).on('end', () => {
      const body = JSON.parse(raw);
      asked.push({ ...body, beta: req.headers['anthropic-beta'] });
      const a = answer(body);
      if (!a) return;
      res.writeHead(a.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(a.status ? { type: 'error', error: { type: 'api_error', message: 'down' } }
        : { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: a.stop ?? 'end_turn', stop_sequence: null, content: a.text === undefined ? [] : [{ type: 'text', text: a.text }], usage: { input_tokens: 100, output_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const client = new Anthropic({ apiKey: 'test', baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, maxRetries: 0 });
  const warnings: string[] = [];
  return { asked, warnings, brain: new Brain(cfg, { warn: (o: any) => { warnings.push(o.kind); } }, client) };
}
const options = parseOptions('For sales, press 1. For account changes, press 2.');
const used: any[] = [];
const use = (...a: any[]) => { used.push(a); };

describe('the model', () => {
  it('picks a menu option, and is charged for it', async () => {
    const f = await fake(() => ({ text: '{"digit":"2","confidence":0.9}' }));
    expect(await f.brain.chooseOption('For sales, press 1. For account changes, press 2.', options, [], brief, use)).toMatchObject({ digit: '2' });
    expect(f.asked[0]).toMatchObject({ model: 'claude-haiku-5-5', thinking: { type: 'disabled' } });
    expect(f.asked[0].output_config.format.type).toBe('json_schema');
    expect(used.at(-1)).toEqual(['claude-haiku-5-5', 100, 10]);
  });
  it('is ignored when it picks a key that was not offered', async () => {
    const f = await fake(() => ({ text: '{"digit":"7","confidence":0.99}' }));
    expect(await f.brain.chooseOption('', options, [], brief, use)).toBeNull();
  });
  it.each([
    ['declines', { stop: 'refusal' }], ['breaks its format', { text: 'sure thing' }], ['is down', { status: 529 }], ['says nothing', null],
  ])('gives way to the rules when it %s', async (_n, a) => {
    const f = await fake(() => a);
    expect(await f.brain.classify('Hello?', { onHold: true, recent: [] }, use)).toBeNull();
  });
  it('writes the report with fallbacks on', async () => {
    const f = await fake(() => ({ text: '{"promises":["They will cancel it on Friday."],"summary":"They will cancel on Friday.","reference_number":null,"outcome":"connected"}' }));
    expect((await f.brain.report({ brief: {}, outcome: 'connected', transcript: '' } as any, use))!.summary).toContain('Friday');
    expect(f.asked[0]).toMatchObject({ model: 'claude-opus-5-6', fallbacks: 'default' });
    expect(f.asked[0].beta).toContain('server-side-fallback');
  });
  it('can fail through a whole call without anyone noticing', async () => {
    const f = await fake(() => ({ status: 500 }));
    await withWorld({}, async (w) => {
      w.net.book[USER] = { answer: user() };
      const e = await finished(w, (await ask(w, 'Cancel my broadband on the practice line.')).id);
      expect(e.outcome).toBe('connected');
      expect((await w.repo.report(e.id))!.summary).toContain('I reached a person');
    }, { brain: f.brain });
    expect(f.asked.length).toBeGreaterThan(1);
  });
});
