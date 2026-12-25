# Hold My Call: an agent that sits on hold, works the menu, and hands you the phone

This document is the build context for a voice agent built for the Twilio Voice AI Hackathon (December 2026 to January 2027). It is written to be handed to a coding agent as the single source of truth, so the agent can build without coming back with questions. It describes the problem, the user, the full feature surface, what Twilio can and cannot do, the data model, the stack, the build order, the demo script, and the parts that will decide whether this ships.

If you only have five minutes, read section 13. It lists everything in this document that was not verified, and section 14, which is the submission checklist with the dates that matter.

Repository name: `hold-my-call`. Working product name: Hold My Call.

---

## 1. What is being built, in one paragraph

Hold My Call is a phone number you call to hand off a call you do not want to make. You tell it in one breath what you need, which number to dial, and what it may and may not say. It hangs up on you, dials the business, listens to the menu, presses the right keys, sits through the hold, and when a human being finally says hello it calls you back and joins the two calls together. Afterwards you get a page with the recording, the transcript, the menu path it took, how long it waited, and any reference number the representative gave. The agent never pretends to be you. It is your assistant on the line, and its job is to get you to a human in the shortest possible time with the smallest possible loss of context.

The promise is narrow on purpose. It is not "AI that talks to businesses for you". It is "you will not spend forty minutes of your life listening to hold music again, and when the call connects you will be the one talking".

## 2. Who this is for

Four kinds of caller, in order of how much pain this removes.

**The person who cannot sit on hold.** A delivery rider between drops, a shopkeeper at the counter, a nurse on a shift, a student in a lab. They have a phone and no forty free minutes. Today they either do not make the call or they make it and lose the time.

**The person making calls for someone else.** A son in Bengaluru handling his mother's pension office, insurance claim, or hospital billing. The call is in a language and a vocabulary he half knows, the hold is long, and the outcome is a reference number he has to write down and pass on.

**The small business chasing something.** A refund, a faulty installation, a GST portal problem, a payment gateway that has held settlement for nine days. The owner makes these calls personally and they are the worst hours of the week.

**The person whose first language is not the one the call centre uses.** The menu is in English, the representative switches to Hindi, and the account details are in neither. This user needs a line that can hold, and later interpret, not a chatbot.

There is a second customer, the one who pays. Clinics, diagnostic labs, insurers, e-commerce support desks and internet providers all receive the same call hundreds of times a day from people who only want a status. If those calls arrived pre-briefed, with the account number and the exact question, the receiving side saves time too. That is the version of this product that has a business, and section 12 says why it is harder than it looks.

## 3. What the call looks like today, and where it breaks

Every one of these steps is a place where the current experience fails, and each failure is a design requirement.

**3.1 You dial and get a menu you did not ask for.** "Please listen carefully as our options have changed." Six options, a submenu, and a seventh option that returns to the main menu. The option you want is sometimes under "existing customers", sometimes under "billing", sometimes only reachable by pressing zero.

**3.2 You wait, and the waiting is not empty.** Hold music, then a recorded apology, then a survey offer, then music again. The only information on the line is a claim that your call is important. Nothing tells you whether you are third or thirtieth.

**3.3 The line drops.** After eleven minutes the call ends. You start again at the menu. Nothing carries over, including the fact that you already gave your account number twice.

**3.4 A human arrives with no context.** The representative says "how can I help" and you explain from zero. If you are transferred, you explain again, sometimes to a department that cannot see the first department's notes.

**3.5 The answer arrives as speech only.** A complaint number, a reference number, a date, a name. You are walking, or driving, or in a noisy shop, and you have nothing to write with. Later you cannot remember whether it was 4471 or 4417.

**3.6 The call you needed was not the call you made.** You wanted a resolution. You got a promise that someone will call back, and no record that the promise exists.

**3.7 The person who pays for this is not the person on hold.** The time is invisible in any budget. It shows up as a shop that closed for an hour, a shift worker who took the call in a stairwell, a parent who gave up and paid the wrong bill.

The design consequence: the value is in the waiting, the navigating, and the handoff, not in the conversation. A voice agent that talks well but cannot survive a phone menu solves nothing.

## 4. Users and what each one needs

**4.1 The caller (the account holder).** Needs one number, no app, no account, and a promise that is kept. Wants to speak the brief in under thirty seconds. Wants to be told the moment a human is on the line. Wants the outcome as a link, not as a memory. Must be able to cancel a call in progress and must never be charged for a call that never connected.

**4.2 The representative at the business.** Needs to know within two seconds that this is an assistant acting for a customer, which customer, and what the customer wants. A representative who thinks they are talking to a bot will hang up or read a script. A representative who hears "I have Mr X on the line, he wants to cancel his connection and needs the account number confirmed" will do the work.

**4.3 The operator (whoever runs the line).** Needs a console showing live calls, the menu path being attempted, spend so far, a kill switch per call, and a blocklist. Needs to see failures grouped by business, because the same IVR failing fifty times is a product bug, not fifty user errors.

**4.4 The business being called (indirect).** Needs the call to be a normal, single, human-initiated call at a reasonable hour, not a robocall. This is a constraint, not a nicety: it decides whether the product is allowed to exist.

## 5. What Twilio actually allows, as of December 2026

This section decides the architecture. Every claim here was read from Twilio's own documentation in December 2026. Treat all of it as something that can change without notice, and verify each item on day one before building on it.

### 5.1 Programmable Voice and outbound calls

Twilio can place an outbound call to any number it is permitted to call, and run TwiML on that call. That is the core of this product: the agent's leg is an outbound call to the business, and TwiML controls it. The user's leg is an inbound call to a Twilio number. Both legs are ordinary Programmable Voice calls, billed per minute.

### 5.2 ConversationRelay, used as an ear and a mouth

`<Connect><ConversationRelay>` hands the audio of a call to a WebSocket server the developer runs. Twilio does speech to text and text to speech, and sends JSON messages. The application sends text back and Twilio speaks it.

The attributes that matter for this product, with defaults as documented:

| Attribute | What it does | Default |
| --- | --- | --- |
| `url` | WebSocket endpoint for the session | required |
| `welcomeGreeting` | First thing spoken on the call | none |
| `welcomeGreetingInterruptible` | Whether the greeting can be interrupted, `none`, `dtmf`, `speech`, `any` | `any` |
| `language` | Sets both STT and TTS language | `en-US` |
| `transcriptionLanguage` | STT language, overrides `language` | none |
| `transcriptionProvider` | `Google` or `Deepgram` | `Deepgram` |
| `speechModel` | Provider model, `nova-3-general` for most Deepgram languages | language default |
| `ttsProvider` | `Google`, `Amazon`, `ElevenLabs` | `ElevenLabs` |
| `voice` | Provider voice id | provider default |
| `interruptible` | Whether caller speech or DTMF stops playback, `none`, `dtmf`, `speech`, `any` | `any` |
| `dtmfDetection` | Send keypresses to the application | `false` |
| `reportInputDuringAgentSpeech` | Receive prompts and DTMF while the agent is speaking | `none` |
| `turnDetection` | Twilio's semantics-aware end-of-turn model | `false` |
| `eotThreshold` | Confidence needed to end a turn, 0.5 to 0.9 | `0.8` |
| `turnMinSilence` | Silence in ms before a turn ends, 100 to 2000 | `300` |
| `speechTimeout` | Delay after speech before the final prompt, 600 to 5000 or `auto` | none, 2000 with turn detection, 3000 with Deepgram Flux |
| `interruptSensitivity` | How easily speech interrupts, `high`, `medium`, `low` | `high` |
| `hints` | Words and phrases likely to appear in speech | none |
| `applicationReconnect` | Reconnect the WebSocket after a drop, buffering up to 500 events or 10 seconds | `false` |

Messages from Twilio: `setup` (session id, call SID, from, to, direction, custom parameters), `prompt` (transcript, `lang`, `last`), `dtmf`, `interrupt` (which includes `utteranceUntilInterrupt`, the text that had been spoken when the caller cut in, and `durationUntilInterruptMs`), `info`, `error`.

Messages to Twilio: `text` (token, `last`, `lang`, `interruptible`, `preemptible`), `play` (a media URL, loop, `interruptible`, `preemptible`), `sendDigits`, `language` and `config` (change language, voice, hints mid-call), `end`.

Two consequences that decide the build:

1. `reportInputDuringAgentSpeech` defaults to `none`. If the agent is talking to a menu or to a representative, keypresses and speech from the other side are not delivered unless this is set. Set it deliberately and test it.
2. If the caller never speaks, Conversation Relay sends no `prompt` at all. Every silence in this product needs its own timer on the server.

Twilio states median latency under 0.5 seconds and under 0.725 seconds at the 95th percentile for Conversation Relay, described as internal benchmarks. Treat those as the platform's claim, not as a guarantee, and measure the end to end time in the demo build, because the LLM and the network sit on top.

### 5.3 Sending DTMF

Three ways, all documented:

- A `sendDigits` message on the Conversation Relay socket, digits `0-9`, `w`, `#`, `*`, where `w` is a pause.
- The `<Play digits="ww2">` TwiML verb, which plays tones on the call. Lowercase `w` is a half second pause, uppercase `W` is one second.
- The `sendDigits` attribute on `<Dial>` for extensions.

This is how the agent works a menu: it hears the menu through the transcript, decides the digit, and sends it.

### 5.4 Detecting a human

There is no product that tells you "a human just picked up this call". What exists:

- Answering Machine Detection on outbound calls, billed at $0.0075 per call, built for voicemail detection. It answers "machine or human at answer time", which is not the question here, because the interesting answer time is twenty minutes into a hold.
- Speech to text on the agent's leg. Hold music produces either nothing or nonsense; a representative produces sentences with a greeting, a name, a company, and a question. In practice the reliable signal is a short classifier over the last few transcripts plus the audio behaviour: continuous audio with no words, then words, then a question.
- Twilio Conversation Intelligence streaming transcription, billed separately, if the built-in transcript is not enough.

Design consequence: human detection is a heuristic with a confidence score, and the product must be honest that it is one. The cost of a false positive is a bad handoff, so the safe failure is to keep waiting and tell the user "still on hold at 12 minutes".

### 5.5 Bridging two legs

There is no single API that joins two Conversation Relay sessions. The workable patterns:

- **Conference.** Put the agent's leg and the user's leg into the same `<Conference>`. The agent's Conversation Relay session ends when its leg is redirected into the conference, so the bridge must be planned before it is needed: keep the agent's leg on TwiML that can be redirected, and hold the user's leg on a TwiML document that parks it in the conference room.
- **Redirect.** Modify the live call with the Calls API so the agent's leg joins a conference room, then call the user and put them in the same room.
- **Warm transfer.** Dial the user as a new outbound call, speak a short "a human is on the line at the billing desk, connecting you now", and drop both into the conference.

What cannot be done: keep the Conversation Relay session alive while the agent's leg is inside a conference and also speak into the conference. Once the leg is redirected, the agent is no longer in the conversation. That is acceptable for this product, because after the handoff the agent's job is done, but it means the handoff is one-way and must be timed correctly.

### 5.6 Recording and transcription

Call recording is $0.0025 per minute plus storage at $0.0005 per minute per month. Batch transcription is $0.024 per minute and streaming transcription is $0.027 per minute. For this product the recording is a user-facing artefact (proof of what was said, and the reference number), so it is not optional. Recording consent is a legal question, handled in section 12.

### 5.7 Agent Connect or plain Conversation Relay

Twilio Agent Connect (TAC) is an SDK, in Python and TypeScript, that connects an existing LLM application to Twilio channels. It handles the WebSocket for voice, webhooks for messaging, session management, and optionally Conversation Memory (profiles, history, recall). Twilio describes it as middleware, not an agent runtime. Voice runs through Conversation Relay or OpenAI Realtime.

For this product, plain Conversation Relay with a custom WebSocket server is the better fit on day one: the agent's leg is a machine talking to a machine, and the state machine is unusual (menu navigation, hold detection, bridging). TAC's value would be Conversation Memory across calls ("this is the third time Mr X has called about the same refund"), which is a phase two feature. Do not start with TAC and then fight it. Start with the socket, and add Conversation Memory only if the time allows.

Conversation Memory pricing, for the record: $0.005 per daily utilized profile, $0.0028 per 1K characters generated, $0.007 per recall.

### 5.8 Numbers, and the India problem

Twilio's India regulatory page lists toll-free numbers on the +91800 prefix, and the address requirement for both individuals and businesses is that the address must be outside the country. There is no self-serve Indian local number on that page. Practical consequence for a builder in Bengaluru: buy a United States local number and accept that the judge, the user, and the business all see a foreign number. Outbound rates depend on the destination country, so check the console rate for India rather than assuming the US numbers apply.

This is a real product constraint, not a hackathon detail. A US caller ID on a call to an Indian call centre is more likely to be treated as spam. Section 12 lists it as a hard problem.

### 5.9 What it costs to run

United States rates, read from Twilio's pricing pages in December 2026:

| Item | Price |
| --- | --- |
| Local number | $1.15 per month |
| Inbound local call | $0.0085 per minute |
| Outbound US and Canada | $0.0140 per minute |
| Conversation Relay | $0.07 per minute |
| Media Streams | $0.0044 per minute |
| Answering machine detection | $0.0075 per call |
| Call recording | $0.0025 per minute, storage $0.0005 per minute per month |
| Batch transcription | $0.024 per minute |
| Streaming transcription | $0.027 per minute |
| Premium TTS, outside Conversation Relay | $0.0032 per 100 characters neural, $0.0130 generative |

A worked errand, which is the number the business model has to survive:

- Agent leg on hold for 25 minutes: 25 × ($0.07 + $0.0140) = $2.10.
- User intake call, 2 minutes: 2 × ($0.07 + $0.0085) = $0.157.
- Bridge, 3 minutes, both legs live: 3 × ($0.07 + $0.0140 + $0.07 + $0.0085) = $0.49.
- Notification call, 1 minute: $0.0785.
- LLM and translation: cents, depending on the model.

Roughly $2.80 per errand, dominated by hold time. The hackathon promo code is $25, which is about eight errands. That single fact shapes the demo: the judge-facing number must run a short mock menu with a 60 to 90 second hold, or a single curious judge can spend the whole credit.

## 6. The feature surface

Grouped so that each group can be built and tested on its own.

### 6.1 Intake call

The user calls the Twilio number. The agent greets, asks three things in one go (what you need, which number to dial, anything it must not say), reads the brief back, and confirms. Target: under 40 seconds, three turns, no forms. If the user has called before, the brief is pre-filled from the last call and the agent asks "same as last time, or something new".

### 6.2 The brief

A structured object, not a transcript: intent (cancel, chase, book, complain, ask status), target number, account identifiers the user is willing to have spoken aloud, a list of things the agent must not do (do not accept an offer, do not share the card number, do not agree to a payment), and a preferred outcome. The brief is what the agent is allowed to say, and nothing outside it.

### 6.3 Dialing and identity

The agent dials the target, presents a caller ID, and if it reaches a human immediately says one sentence: "Hello, I am an automated assistant calling on behalf of a customer who is on the line and will join in a moment." It never claims to be the account holder. It never answers authentication questions. If asked for a date of birth, an OTP, a card number or a password, it says the account holder will answer that and requests the handoff.

### 6.4 The menu navigator

Listen to the menu, transcribe it, map the options to the brief, choose a digit, send it, and record the path. Handle: menus that repeat, menus that change ("our options have changed"), menus that require a spoken answer instead of a keypress, menus with a submenu, and menus that loop back. Store every menu it has seen for a given number so the second call to the same business is faster.

### 6.5 The hold

Detect music, silence, recorded announcements and survey offers. Keep the user informed by SMS at intervals ("on hold at the billing desk, 8 minutes so far"). Keep the line alive. If the hold exceeds a configured limit, end the call cleanly, log it, and offer to retry at a quieter hour rather than burning credit silently.

### 6.6 The human

Classify the moment a person starts speaking. Distinguish a greeting from a recorded message. Then act fast: acknowledge, state the brief in one sentence, and ask for the handoff.

### 6.7 The bridge

Call the user, say what is happening in one sentence, and join both legs into a conference. If the user does not pick up within a configured window, tell the representative the customer is unavailable, take a callback number, and record it. Never leave a representative holding silence.

### 6.8 The report

A page per errand: the brief, the number, the menu path with timestamps, hold duration, who answered, the recording, the transcript, the reference number if one was given, and the outcome (connected, no human, wrong department, authentication required, abandoned). The report is the product's memory and the user's evidence.

### 6.9 Retries and follow-up

Retry policy per errand: how many attempts, at what hours, with what escalation. A retry reuses the brief and the menu path. Follow-up is deliberately manual in v1: the report offers "call again" and "remind me tomorrow", and the agent does not autonomously dial the same business on a schedule.

### 6.10 Operator console

Live calls with state, current menu, hold time, spend; a per-call kill switch; a blocklist by number; a spend cap per day; and a failure view grouped by business number so that a broken IVR shows up as one problem.

### 6.11 Guardrails

Disclosure of automation on every call. No impersonation. No payment, no OTP, no password, no card number, ever. Recording consent handled per jurisdiction. A hard cap on concurrent calls per user. A blocklist for emergency, government identity and medical emergency numbers, which this product must never call.

### 6.12 What this deliberately does not do

It does not negotiate. It does not accept offers, waive fees, or agree to anything on the user's behalf. It does not call anyone who has asked not to be called by agents. It does not make calls the user did not start. Each of these is a product boundary that keeps the thing legal and keeps the demo honest.

## 7. The data model

Written to settle arguments. Field lists are the minimum.

**User**: id, phone_e164 (the identity, no password), display_name, language, created_at, spend_cap_per_day, blocked_at.

**Brief**: id, user_id, intent, target_number_e164, target_label, account_identifiers (encrypted, field level), forbidden_actions (array), preferred_outcome, notes, created_at, confirmed_at.

**Errand**: id, brief_id, status (queued, dialing, in_menu, on_hold, human_detected, bridging, connected, completed, failed, abandoned), attempts, started_at, ended_at, outcome_code, reference_number, spend_cents.

**CallLeg**: id, errand_id, role (user, target, bridge), call_sid, from_e164, to_e164, direction, started_at, ended_at, status, recording_url, transcript_url, cost_cents.

**MenuNode**: id, target_number_e164, captured_at, transcript, options (array of digit, label), chosen_digit, confidence, source_call_sid. Menus are learned per number and reused, and they expire, because menus change.

**HoldPeriod**: id, call_leg_id, started_at, ended_at, kind (music, silence, announcement, survey), human_confidence.

**Handoff**: id, errand_id, detected_at, first_words, bridge_started_at, bridge_ended_at, user_answered (boolean), callback_number_taken.

**Report**: id, errand_id, summary, menu_path, hold_seconds, outcome, reference_number, recording_url, transcript_url, created_at, shared_with (array of user ids).

**SpendLedger**: id, errand_id, leg_id, kind (voice, relay, recording, transcription, llm), units, unit_price, amount_cents, at.

**AuditEvent**: id, actor (user, operator, agent), action, object_type, object_id, payload_hash, at. Append only.

Rules the schema must enforce:

- An errand cannot start without a confirmed brief.
- A call leg cannot exist without an errand.
- No errand can speak an account identifier that is not in its brief.
- No errand can complete without an outcome code.
- Every minute billed maps to a SpendLedger row. If the ledger and the console disagree, the ledger wins.
- A recording is never deleted while its errand is open or disputed, and recordings expire on a stated schedule after that.
- The agent can never hold a payment credential. There is no field for one.

## 8. What the platform cannot do, stated plainly

- **Answer authentication for the user.** OTPs, dates of birth, card digits, security questions. The agent must hand back. Any design that promises otherwise is a lie that fails on the first real call.
- **Guarantee a human.** Some lines have no human, some hide one behind a callback, some are closed.
- **Parse every menu.** Voice menus that require a spoken answer, menus in a language the STT does not handle well, and menus that change mid-call will fail. The failure must be visible and cheap, not silent.
- **Detect hold music reliably.** There is no signal for "hold" in the API. It is inferred from audio and transcripts.
- **Speak and listen through a bridge.** Once the legs are joined, the agent is out. The handoff is one way.
- **Control the far end.** The agent cannot make a representative stay on the line, and cannot stop a business from hanging up on an automated caller.
- **Avoid the latency of a relay.** Every turn is STT plus the model plus TTS. Twilio's own figure is a median under 0.5 seconds for the voice layer; the application adds to it.

## 9. The stack and the shape of the system

**Runtime**: Node 20 and TypeScript. Fastify for HTTP and TwiML, `ws` for the Conversation Relay socket. One process per environment is enough for a hackathon and for the first hundred users; a call's state lives in Postgres so a restart does not lose the errand.

**State**: Postgres (Supabase is fine). Tables from section 7. The errand state machine is a single module with explicit transitions, because the bugs in this product are all state bugs.

**Deploy**: a host that keeps the process warm and terminates TLS for `wss`. A free tier that sleeps will drop a call, and a judge dialing at 2am is exactly the case that must work. Budget for one always-on instance.

**Model**: a fast, cheap model for menu reading and classification, and a stronger one for the handoff sentence and the report summary. Menu classification is a small task with a short expected output: one digit and a confidence. Do not send a 20 second hold transcript to an expensive model.

**Storage**: object storage for recordings and transcripts, signed URLs in the report.

**Console**: a single server rendered page or a small React app. Live errands, spend, kill switch. No design work needed beyond legibility.

```
user phone  ---->  Twilio number  ---->  TwiML: <Connect><ConversationRelay>  --->  our WS server
                                                                                        |
business phone <---  Twilio outbound call <--- TwiML: <Connect><ConversationRelay> <-----+
                                                                                        |
                          menu transcript -> digit -> sendDigits -> hold -> human -> bridge
                                                                                        |
user phone  <---  Twilio outbound call  ---->  <Conference>  <---  redirected agent leg
```

Latency budget per turn, to be measured rather than assumed:

| Step | Target |
| --- | --- |
| End of speech to prompt message | under 800 ms |
| Prompt to first token sent | under 400 ms |
| First token to first audio | under 500 ms |
| Menu transcript to digit sent | under 1500 ms |
| Human detected to bridge started | under 5000 ms |

## 10. Build order

Six phases. Each one ends with something that can be shown, and the riskiest assumption is tested first.

**Phase 0, days 1 and 2: the leg.** Buy a US number. Place an outbound call with `<Connect><ConversationRelay>` in the TwiML. Confirm that an outbound call supports Conversation Relay exactly like an inbound call, that `sendDigits` reaches the far end, and that `reportInputDuringAgentSpeech` behaves as documented. Call a real public IVR and record what arrives. Exit criterion: a transcript of a real menu, and a digit successfully pressed.

**Phase 1, days 3 to 6: the navigator.** Menu to options to digit, with confidence. Handle a submenu and a loop. Store menus per number. Exit criterion: navigate a real two-level IVR to a department without a human in the loop.

**Phase 2, days 7 to 9: hold and human.** Hold classification, human classification, timers, SMS updates, a clean abort. Exit criterion: sit on a real hold for ten minutes, detect the human, and log the confidence.

**Phase 3, days 10 to 13: intake and brief.** Inbound call, brief capture, read-back, confirmation, and the rule set for what the agent may say. Exit criterion: a stranger can hand off a call in under 40 seconds.

**Phase 4, days 14 to 17: the bridge.** Conference room, user callback, one-sentence notification, join, and the failure path where the user does not answer. Exit criterion: a real handoff where a representative speaks to the user, not to the agent.

**Phase 5, days 18 to 21: the report, the console, and the mock menu.** Report page with recording and transcript, operator console with kill switch and spend, and a mock IVR on a second Twilio number with a 90 second hold so judges can test the whole flow cheaply. Exit criterion: an end to end errand on the mock line, from a phone, in under five minutes.

**Phase 6, days 22 to 24: the video.** Stop building at this point. The video is a scored criterion and a late video is worth less than a missing feature. Record, cut, publish, submit.

## 11. The demo script

Under three minutes, live call visible in the first ten seconds, no setup, no dead air. Two phones on a table, one laptop showing the console.

**0:00 to 0:12.** Close on a phone already on hold, music audible, a timer at 14:32. Voice over one line: "This is the call nobody wants to make." Cut to the agent's number being dialed.

**0:12 to 0:40.** The user calls Hold My Call and says, in one breath: "Cancel my broadband, ask for the retention offer, do not accept anything, call this number." The agent reads it back in one sentence and confirms. The user hangs up.

**0:40 to 1:10.** Split screen: the console shows the errand dialing, then the menu transcript appearing line by line, then the digit being sent, then the hold timer running. Voice over: "It hears the menu, picks the option, and waits."

**1:10 to 1:40.** The user's phone rings. "A human just picked up at the billing desk. Connecting you now." The bridge. The representative says "hello, how can I help", and the user talks. This is the shot the judges remember, so hold it and do not narrate over it.

**1:40 to 2:05.** Cut to the report: menu path, hold time, the recording, the transcript, the reference number the representative gave.

**2:05 to 2:25.** The harder case, 20 seconds: a line where the representative asks for a date of birth. The agent says the account holder will answer that, and bridges. Voice over: "It never pretends to be you."

**2:25 to 2:45.** One line on what it is, one on who it is for, one on Twilio: Conversation Relay listening and speaking on the outbound leg, `sendDigits` for the menu, a conference for the handoff.

**2:45 to 3:00.** The number on screen, and the repo URL. Stop.

Rules for the shoot: show a live call before anything else, cut every loading state, no music with a copyright claim, and record the audio from the handset, not from the room.

## 12. The hard problems that decide whether this ships

Ordered by how likely each is to kill the product.

**12.1 Menus that do not behave.** IVR trees are the whole product and they are hostile: changing options, spoken menus, hold music with lyrics, submenus that time out, and "press zero for an operator" that sometimes lies. The mitigation is a learned menu store per number, a visible confidence, and a cheap failure path. The honest position is that this works on most menus and fails on some, and the console shows which.

**12.2 Human detection.** The false positive is expensive: the agent hands the user to a recorded announcement, or worse, hands a representative a silent line. Build the classifier conservatively, and tell the user what is happening while waiting.

**12.3 The handoff window.** A representative will wait a few seconds, not thirty. The user must be called before the handoff is needed, or the bridge must happen in one step. This is a timing problem that only shows up in real calls, so it must be built and tested early, not at the end.

**12.4 Authentication.** The moment a business asks for something only the account holder knows, the agent is finished. The product must recognise that moment and hand off, and the brief must say what the user is willing to answer. Getting this wrong turns a useful product into a security problem.

**12.5 Consent, recording and disclosure.** The agent must say it is an automated assistant. The call is recorded. Recording consent rules differ by country and, in the United States, by state. In India, the user's own data in the brief falls under the DPDP Act, so identifiers are stored encrypted, field level, and deleted on a stated schedule. The business's terms of service may prohibit automated calls; the product's answer is that every call is user initiated, one call, one human's request, and that a blocklist exists for numbers that object.

**12.6 A foreign caller ID.** A Bengaluru builder will run this on a US number, and Indian call centres treat unknown foreign numbers worse than local ones. This is not fixable inside the hackathon. It is fixable in the product by supporting the user's own verified number as caller ID, which needs Twilio verified caller IDs and, in India, regulatory work that is out of scope.

**12.7 Cost per errand.** Twenty five minutes of hold costs about $2.10 in platform fees before anything else. A subscription must either cap minutes or price per errand. The hackathon credit is $25, which is about eight errands, so the judge-facing line must be the mock menu with a short hold.

**12.8 Reliability under a long wait.** A dropped WebSocket twenty minutes in wastes the entire errand. `applicationReconnect` buffers up to 500 events or 10 seconds; that is not a plan, it is a safety net. The errand must be resumable: state in Postgres, a re-dial policy, and a user-visible status.

**12.9 Abuse.** The same mechanism that saves a nurse forty minutes can be pointed at a thousand numbers. The product needs per-user concurrency limits, a spend cap, a blocklist, and no bulk API in v1. Twilio's acceptable use policy is the floor, not the ceiling.

**12.10 The temptation to overclaim.** "It resolves your call for you" is a claim the product cannot keep. "It gets you to a human without the hold, and gives you the record" is true, and true is what survives a judge who dials the number.

## 13. Assumptions this document could not verify

Each of these must be checked before it is built on, and each is a place where the plan can be wrong.

1. **Twilio account access from India.** The rules say Conversation Relay is not available on trial accounts, and the promo code is applied when a trial account is upgraded. Whether an India-based individual can upgrade smoothly, with which card, and whether the $25 promo is granted, is unverified. This is the first thing to test on day one.
2. **Conversation Relay on an outbound leg.** Documented as a TwiML noun, so it should behave identically on inbound and outbound calls, but it was not verified here. Test before designing around it.
3. **`sendDigits` reaching a real IVR.** The message exists and is documented; whether digits arrive at the right moment in a real menu, and how much pause is needed, has to be measured.
4. **Human detection accuracy.** No vendor figure exists. The classifier is ours and its accuracy is unknown until measured on real holds.
5. **Bridging a redirected Conversation Relay leg into a conference.** The Calls API can modify a live call; the behaviour of a Conversation Relay session at the moment of redirect, and whether audio survives, needs a test.
6. **India outbound rates and reachability.** Twilio's US rate card does not tell us what an outbound call to an Indian number costs or how it is treated. Check the console.
7. **The India number situation.** The regulatory page read here lists toll-free +91800 numbers only, with an address requirement outside India. If a local number is possible through another route, the product's caller ID problem gets easier.
8. **Judges calling an international number.** The submission must provide a number to dial. A US number is dialable from anywhere at international rates. Whether judges will bother is unknown, which is why the video has to show the whole flow.
9. **Devpost submission fields and the promo form.** The rules describe them; the actual forms were not opened. Do that in the first week, not the last.
10. **Business terms of service.** Whether a given company prohibits automated calls is not something this document establishes. The safe reading is that user-initiated, single, disclosed calls are the only calls this product makes.

## 14. The submission, and the rules that constrain it

From the official rules and the hackathon page, read in December 2026.

- **Submission period**: December 1, 2026 at 9:00 am Pacific to January 25, 2027 at 5:00 pm Pacific. In India that deadline is January 26, 2027 at 6:30 am. Treat January 24 as the real deadline.
- **Judging**: February 4 to February 16, 2027. Winners announced February 19, 2027 at 2:00 pm Pacific.
- **Prizes**: $30,000 in total. Track 1 first place $7,500, second $3,000. Track 2 first $7,500, second $3,000. Six honorable mentions at $1,500. Each project can win one prize.
- **Criteria, equally weighted**: technological implementation, design, potential impact, innovation, presentation.
- **What must be submitted**: a working voice agent built with Conversation Relay, Agent Connect (recommended by Twilio), Media Streams or Elastic SIP Trunking; a text description; a public repository on GitHub, GitLab or Bitbucket with an open source license file that is visible in the About section; a public YouTube video under three minutes; a phone number to dial or an outbound trigger, with login credentials if anything is behind a login; optionally an architecture write-up.
- **New work rule**: the project must be new, or significantly modified after December 1, 2026, and the entrant should explain what was updated during the submission period. This build starts in December 2026, which satisfies it, and the README should say so in one line rather than leave a judge to wonder.
- **Promo code**: $25, requested through the form by January 22, 2027 at 12:00 pm Pacific, one per entrant, first come first served, not fulfilled between December 23 and January 4, expiring January 25, 2027. Request it early.
- **Track**: Track 1, the Voice AI Agent. The agent does real work and starts with a phone call. Track 2 is for characters and personas, and this is not one.
- **License**: MIT. The rules require the license to be detectable at the top of the repository page, so the LICENSE file goes in at creation, not later.
- **The video is a scored criterion.** Live call in the first ten to fifteen seconds, a script written before recording, no setup, no loading screens, under three minutes.

## 15. Why this, and not the obvious alternatives

This was chosen against the field, so the reasoning is worth keeping.

- **A receptionist or dispatcher** is the default entry in this hackathon. Several already exist on Devpost with barge-in and DTMF in the title. A better one is still one of a hundred.
- **A murder mystery hotline** is also already in this hackathon, more than once, and in the market. It is a good demo and a crowded idea.
- **An AI mock interviewer or viva examiner** was considered seriously, because a version of it was built for another event in December 2026. It fits Track 1, but at least six live products do voice mock interviews and vivas, and the Twilio work would be a single leg and an LLM. It would score on presentation and lose on innovation.
- **A phone interpreter** and **an AI call screener** were both checked: both have several shipping products with phone hotlines.
- **Hold My Call** attacks the one thing Twilio's own brief complains about, hold music and menus, with a demo that needs no explanation: a phone sits on hold, then the user's phone rings and a human is on the line. It uses the platform for what the platform is actually good at, which is two real legs and a bridge.
