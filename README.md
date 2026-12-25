# Hold My Call

**Call a number, say what you need in one breath, and hang up. It works the phone menu, sits on hold, and rings you when a person picks up.**

> Phone number: `TO BE ADDED AFTER DEPLOYMENT`. Say *"Cancel my broadband, ask about the retention offer, don't accept anything, and call the practice line."*

The practice line is Northwind Broadband, a business that does not exist. It runs on a second Twilio number with a two-level menu, about a minute of hold music and someone at the end, so the whole thing can be tried in under five minutes without bothering a real call centre.

This project is new. It was designed and built in December 2026, inside the submission period of the Twilio Voice AI Hackathon.

## What happens on a call

1. **You call in.** It takes the errand, reads it back in one sentence and waits for your yes.
2. **It calls the business**, listens to the menu and presses keys. It remembers paths that worked for next time.
3. **It waits.** Recorded messages, surveys and music do not fool it into ringing you. If it is not sure a person is there, it asks.
4. **A person answers.** It says it is an automated assistant, says what you want, and rings your phone while it is still talking.
5. **You are joined to them.** The assistant leaves the call.
6. **You get a report:** recording, transcript, keys pressed, hold time and the reference number they gave.

It never pretends to be you, never accepts an offer, and never gives out a date of birth, password, code or card number. When a business asks for one, it leaves that to you.

## Try it without a phone

Node 22.9 or later. No accounts or keys needed.

```bash
npm install
```

```bash
npm run sim -- --serve
```

This runs the real app against a simulated phone network, plays four calls at 20 times normal speed, and leaves the reports and the operator console open at `localhost:3000`. It shows the logic. It cannot show speech recognition, audio quality or how a real call centre behaves.

```bash
npm test
```

## Run it on real phones

[docs/SETUP.md](docs/SETUP.md) goes from an empty Twilio account to a live number.

## How it uses Twilio

| Need | Used |
|---|---|
| Hearing and speaking on both calls | Conversation Relay, on the inbound call and on the outbound one |
| Pressing keys | Conversation Relay `sendDigits` |
| Joining you to the person | The relay ends with `handoffData`; its action URL answers with a `<Conference>` |
| Voicemail on your phone | Asynchronous answering machine detection |
| Recording | Call Recordings API, started only after the person is told |
| Transcript after the handover | Real-Time Transcription, `<Start><Transcription>` |
| Surviving a dropped socket | `applicationReconnect`, with the state of each errand in Postgres |

Written in TypeScript with Fastify and Postgres. Claude reads unusual menus, borderline greetings and the finished transcript. Rules do everything first and take over whenever the model is slow, unsure or down, so a call never depends on it.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the design and lists what has not been proven yet.

## Limits, stated plainly

- It gets you to a person without the hold. It does not resolve the call for you.
- Some menus will beat it. The console shows which numbers.
- It calls one business at a time per person, inside local daytime hours, under a spending cap. Out of the box it calls only the practice line and numbers you allow.
- It will not call emergency, crisis or government identity lines.

## Documents

[Setup](docs/SETUP.md) · [Architecture](docs/ARCHITECTURE.md) · [Demo script](docs/DEMO.md) · [Submission checklist](docs/SUBMISSION.md) · [Original build brief](docs/BUILD_CONTEXT.md)

MIT licensed.
