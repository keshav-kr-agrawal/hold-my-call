# Architecture

One Node process, one Postgres database, two Twilio numbers.

```
 you ──call──▶ MAIN_NUMBER ──▶ /ws/intake   IntakeSession    takes and confirms the brief
                                   │
                                   ▼
                              Switchboard    owns the errand from "confirmed" to "report written"
                                   │
 business ◀──call── MAIN_NUMBER ──▶ /ws/agent   AgentSession   menu, hold, person
                                   │  a person answers: ring the user, keep talking
 you ◀──call── MAIN_NUMBER ────────┤
                                   ▼
                      relay ends ▶ action URL ▶ <Conference>   both people, no assistant
```

| Folder | Job |
|---|---|
| `src/domain` | Rules with no input or output: states, who may be called, secrets, money, wording |
| `src/brain` | Reading menus and people. Rules first, model second |
| `src/calls` | The live sessions and the switchboard |
| `src/telephony` | The only code that knows Twilio |
| `src/db` | Schema and queries |
| `src/web` | Webhooks, report, console |
| `src/mock` | The practice business |
| `sim` | A stand-in for Twilio |

## Decisions worth knowing

**Rules first, model second.** A recording repeated every 30 seconds for 25 minutes should not cost 50 model calls. Rules answer clear cases immediately. The model is asked about unclear menus and borderline greetings, has 2.5 seconds, and is ignored if it picks a key that was not offered.

**When unsure, ask.** Ringing someone for a recording is the most expensive mistake. When a line only might be a person, the assistant says it is an assistant and asks if someone is there. A recording cannot answer.

**Ring early.** The user's phone starts ringing while the assistant is still introducing itself. That overlap is most of the difference between a representative who waits and one who hangs up.

**The bridge is a clean ending, not a redirect.** Conversation Relay has a documented way to end: it sends `handoffData` to the action URL, which returns new TwiML. Returning a conference there avoids redirecting a live call from outside.

**Recording starts after the person is told**, pauses during a transfer until the next person is told, and stops if anyone objects.

**One table decides every status change** (`src/domain/state.ts`). Each change names the status it expects to replace, so a hang-up and an answer arriving together cannot both win.

**The database enforces its own rules**: no errand starts without a confirmed brief, the audit log and spend ledger are append only, and a recording cannot be removed while its errand is open or disputed.

## When things fail

| Failure | What happens |
|---|---|
| Our socket drops or the server restarts | Twilio reconnects and the errand resumes from the database |
| The business's line drops on hold | Calls back once, using the learned menu path |
| The user does not answer, or voicemail does | Asks the person for a callback number and reference, and puts them in the report |
| Transferred to another team | Stops ringing the user, waits for the next person |
| A machine asks for a secret | Rings the user and joins them to the machine |
| The person refuses assistants | Apologises, hangs up, blocks the number for good |
| Model slow, down or declining | Rules answer |

## Security and privacy

Every webhook and socket must carry a valid Twilio signature, and sockets also carry a token bound to their errand. Account numbers are encrypted with AES-256-GCM. Card numbers are stripped from transcripts. Report links hold 192 random bits; the spoken code needs the phone's last four digits and is rate limited. The console sits behind a password. Recordings, transcripts and account numbers are deleted after `RETENTION_DAYS`.

## What is proven and what is not

**No call has been placed on Twilio yet.** Everything below was tested against the simulator, which fetches real TwiML over HTTP with real signatures and opens real sockets, but moves text instead of sound. The model calls were tested against a stand-in server.

| Assumption in the build brief, section 13 | Status |
|---|---|
| 1. Upgrading an account from India | Open. Only the account holder can test it |
| 2. Conversation Relay on an outbound call | Supported by the documentation. Not yet tried |
| 3. `sendDigits` reaching a real menu at the right moment | Open. Tune `menuSettle` after the first real call |
| 4. Accuracy of human detection | Open. The rules pass the examples in `test/brain.test.ts`, which we wrote ourselves |
| 5. Moving a relay call into a conference | Documented through the action URL. Not yet tried |
| 6. Cost of calling India | Open. Check the console and set `OUTBOUND_RATES`; until then unlisted countries are costed at $0.10 a minute |
| 7. Indian caller ID | Open. Not needed for the demo |
| 8, 9. Dialling from abroad, Devpost forms | See the submission checklist |
| 10. Terms of service of a business | Each call is one person's request, disclosed, and a refusal is permanent |

Differences from the build brief: Node 22 instead of 20, which reached end of life in April 2026. Costs also count conference minutes, at $0.0018 per person per minute, which the brief left out; confirm that figure on Twilio's price list.

**`HOLD_AUDIO`** forks the call audio to label a hold as music or silence. It is off, and has only been tested on generated tones. Twilio allows four audio forks per call and transcription uses two, so read their limits before adding more.
