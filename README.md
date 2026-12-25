# Hold My Call

**Call a number, say what you need in one breath, and hang up. It works the phone menu, sits on hold, and rings you when a person picks up. If they promise you something, it checks that it happened, and calls them back if it did not.**

> Phone number: `TO BE ADDED AFTER DEPLOYMENT`. Say *"Chase my refund for a billing dispute, and call the practice line."*

The practice line is Northwind Broadband, a business that does not exist. It runs on a second Twilio number with a two-level menu, about a minute of hold music and someone at the end, so the whole thing can be tried in one sitting, broken promise included, without bothering a real call centre.

![The front page: a pink message slip beside the words Hang up, I'll hold](docs/images/home.png)

This project is new. It was designed and built in December 2026, inside the submission period of the Twilio Voice AI Hackathon.

## What happens on a call

1. **You hand it over**, by calling in and saying it, or by writing a slip on the website and calling to confirm. Either way it reads the errand back and waits for your yes.
2. **It calls the business**, listens to the menu and presses keys. It remembers paths that worked for next time.
3. **It waits.** Recorded messages, surveys and music do not fool it into ringing you. If it is not sure a person is there, it asks.
4. **A person answers.** It says it is an automated assistant, says what you want, and rings your phone while it is still talking.
5. **You are joined to them.** The assistant leaves the call.
6. **You get a report:** recording, transcript, keys pressed, hold time and the reference number they gave. You can watch the call live there, and delete it for good afterwards.

7. **It holds them to their word.** When the person says "the refund will reach you within five working days", it writes down the words, the name and the date. When that day has passed it rings you and asks if it happened. If not, it calls them back, waits on hold again, and tells the next person: *"On Tuesday, December 15, Priya on your team told them, and I quote: 'The refund will reach you within five working days.' That has not happened. The reference is NW79480."* Then it rings you.

**To see all of it in one try, ask for the practice line** and say *"chase my refund, and call the practice line"*. There, the day comes about a minute after you hang up.

![A report, with the reference number stamped on the slip and the conversation beside it](docs/images/report.png)

Rules you give it, such as "don't say I'm moving", are kept by code: those words are taken out before anything is said, and the website shows you the sentence first. It never pretends to be you, never accepts an offer, and never gives out a date of birth, password, code or card number. When a business asks for one, it leaves that to you.

## Try it without a phone

Node 22.9 or later. No accounts or keys needed.

```bash
npm install
```

```bash
npm run sim -- --serve
```

This runs the real app against a simulated phone network, plays five calls at 20 times normal speed, and leaves the site open at `localhost:3000`. Write a slip there and hand it over: a pretend phone calls in with your code, and you can watch the call from the slip to the report. The operator console is at `/console`, and the terminal prints its login. It shows the logic. It cannot show speech recognition, audio quality or how a real call centre behaves, and every recording in it is the same 15 second sample.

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
| Ringing you when a promise is due | A third Conversation Relay session, on a call to you, that takes speech or a key |
| Surviving a dropped socket | `applicationReconnect`, with the state of each errand in Postgres |

Written in TypeScript with Fastify and Postgres. Claude reads unusual menus, borderline greetings and the finished transcript. It may point to a sentence as a promise; code checks that the sentence was really said and works out the date. Rules do everything first and take over whenever the model is slow, unsure or down, so a call never depends on it.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the design and lists what has not been proven yet.

## Limits, stated plainly

- It gets you to a person without the hold, and goes back if they do not do what they said. It does not resolve the matter for you.
- It notes only promises it can find in the transcript. A date is worked out by code, counts Monday to Friday as working days and knows no public holidays.
- Some menus will beat it. The console shows which numbers.
- It calls one business at a time per person, inside local daytime hours, under a spending cap. Out of the box it calls only the practice line and numbers you allow.
- No real call has been placed yet. [What is proven and what is not](docs/ARCHITECTURE.md#what-is-proven-and-what-is-not).
- The privacy and terms pages are plain-language starting points, not legal advice. Have them checked before opening this to the public.
- It will not call emergency, crisis or government identity lines.

## Documents

[Setup](docs/SETUP.md) · [Architecture](docs/ARCHITECTURE.md) · [Demo script](docs/DEMO.md) · [Submission checklist](docs/SUBMISSION.md) · [Original build brief](docs/BUILD_CONTEXT.md)

MIT licensed.
