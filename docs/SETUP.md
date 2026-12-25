# Setup

About an hour, most of it in the Twilio console.

## 1. Twilio

1. **Upgrade the account.** Conversation Relay does not work on trial accounts. Request the hackathon promo code first, and apply it when you upgrade.
2. **Accept the AI addendum.** In the console: Voice, Settings, General, turn on *Predictive and Generative AI/ML Features Addendum*. Until this is on, calls connect and then go silent.
3. **Buy two US local numbers** with voice. One is the number people call. The other becomes the practice business.
4. **Allow the countries you will call.** Voice, Settings, Geo Permissions. This covers your own phone too, because the assistant rings you back. If your phone is in India, turn India on.
5. **Texts (optional).** US local numbers cannot send texts until A2P 10DLC registration is approved, which can take days. Nothing depends on it: the caller hears a six digit code, and the landing page opens the report with that code and the last four digits of their phone. Set `SMS=false` to stop trying.

## 2. Configuration

```bash
cp .env.example .env
```

Fill in the required block. To make the encryption key:

```bash
openssl rand -base64 32
```

Keep that key. Losing it makes stored account numbers unreadable.

**Claude API.** Get a key at platform.claude.com and set `ANTHROPIC_API_KEY`. The server reads only that variable. Without it the app runs on rules alone. Two things to know: report writing uses `claude-opus-5-6`, which requires 30-day data retention on your organisation, and it has refusal fallbacks switched on, so another Claude model may answer if that one declines. Both models can be changed with `MODEL_FAST` and `MODEL_STRONG`.

**Database.** Leave `DATABASE_URL` empty to use the embedded database, or give it any Postgres 14 or later. The tables are created on start. For Supabase use the *session pooler* address with `?sslmode=no-verify` at the end; that encrypts the connection but does not check the certificate. To check it, use `sslmode=verify-full` with Supabase's root certificate.

## 3. A public address

Twilio must reach the server over `https` and `wss`.

**On your own machine**, start a tunnel to port 3000, put its address in `PUBLIC_URL`, then:

```bash
npm install
```

```bash
npm run dev
```

**On Fly.io**, `fly.toml` is ready. Change `app` to a name of your own first.

```bash
fly launch --copy-config --no-deploy
```

```bash
grep -vE '^#|=$' .env | fly secrets import
```

```bash
fly deploy --ha=false
```

`--ha=false` matters. Run exactly one machine: live calls are held in its memory. Fly's disk is wiped on each deploy, so set `DATABASE_URL` there. Any host that runs a container works, as long as it never sleeps.

## 4. Point the numbers at the server

Check first. This changes nothing:

```bash
npm run setup:twilio
```

Then:

```bash
npm run setup:twilio -- --apply
```

Open `/console/setup`. It lists what is still missing before strangers use it, such as `OPERATOR_NAME` and `CONTACT_EMAIL` for the privacy and terms pages.

## 5. Prove it, in this order

These are the things a simulator cannot answer. Do them before anything else, and write down what you see.

1. **Call the practice number directly** from your phone. You should hear the menu, be able to press 4 then 3, hear music, and reach Maya.
2. **Call the main number** and hand off the practice errand. Watch `/console`. Your phone should ring within about 75 seconds of the hold starting, and you should be talking to Maya.
3. **Hand one off on the website.** On a phone, press *Call and confirm*: the code should key itself in after the greeting starts. Some phones drop the pauses; then key it in by hand.
4. **Check the report**: recording plays, transcript is right, reference number matches.
5. **Let it ring out** on a second try. It should ask Maya for a callback number.
6. **Set `MOCK_REP_NUMBER`** to a friend's phone and try again with a real person answering.
7. **Go round again.** Ask for the practice line to *chase a refund*. About a minute after you hang up it should ring you, pretend the day has come, and call them back quoting the first person. Set `PRACTICE_CHECK_SECONDS=0` to switch that off, or `CHECK_BACK=false` to never ring about promises.
8. **Call one real business.** Add its number to `ALLOWED_TARGETS`, choose one with a menu, and tell the person who answers what this is.

## When something is wrong

| You see | Look at |
|---|---|
| The call connects, then silence or a hang-up | AI addendum, then Twilio's debugger, Monitor, Errors |
| `rejected a request Twilio did not sign` | `PUBLIC_URL` must match the address Twilio calls exactly, and the auth token must be the current one |
| It never rings you | Geo permissions for your country |
| Digits are pressed too early or too late | `menuSettle` in `src/config.ts` |
| It rings you for a recording | Copy the line from the transcript into `test/brain.test.ts`, then adjust `src/brain/listen.ts` |
