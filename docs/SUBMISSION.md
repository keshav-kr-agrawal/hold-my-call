# Submission checklist

Dates, requirements and criteria below were checked against the hackathon page on December 25, 2026. The promo code and judging dates come from the build brief, section 14.

**Track 1, the Voice AI Agent.**

| Criterion, in their words | What to show |
|---|---|
| **Technological implementation.** Real-time speech, interruptions, latency, a non-trivial implementation, an AI model | Three kinds of Conversation Relay call. Partial speech, interruption, `sendDigits`, conference bridge, voicemail detection. Time from "a person answered" to "you are joined" is measured on `/console/speed` |
| **Design.** Does the call feel natural, with turn-taking, a fitting voice and graceful errors? | It asks if it is a good time, repeats itself once on silence, takes a key instead of a word, and never leaves you in silence. Choose `AGENT_VOICE` by ear, on a real phone |
| **Potential impact.** A real problem for a specific audience, and the demo delivers | People who were told "five working days" and heard nothing |
| **Innovation.** Beyond a support bot, apart from existing voice agents | Most voice agents answer for a business. This one works for the caller, remembers what the business said, and goes back with their own words |
| **Presentation.** A live call end to end, easy to follow | [DEMO.md](DEMO.md). The page asks for a live call in the first 10 to 15 seconds |

| When | What |
|---|---|
| January 4, 2027 | Promo codes start being sent again. Request yours before then |
| January 22, 12:00 pm Pacific | Last moment to request the promo code |
| **January 24** | **Treat this as the deadline** |
| January 25, 5:00 pm Pacific | Actual deadline. January 26, 6:30 am in India |
| February 4 to 16 | Judging. The number has to work the whole time |

- [ ] Account upgraded, AI addendum accepted, two numbers bought
- [ ] Deployed on a host that never sleeps
- [ ] The eight checks in [SETUP.md](SETUP.md), section 5, done on real phones
- [ ] The phone number at the top of `README.md`
- [ ] "What is proven" in `ARCHITECTURE.md` updated with what the real calls showed
- [ ] Repository public, MIT licence visible in its About section
- [ ] Video on YouTube, public, under three minutes
- [ ] Devpost form: Track 1, description, number, repository, video, and [ARCHITECTURE.md](ARCHITECTURE.md) as the optional architecture write-up
- [ ] Images on the form: `images/devpost-thumbnail.png` as the thumbnail, then `how-it-works.png`, `report.png` and `home.png`, all in `docs/images`
- [ ] Testing instructions, below, on the form
- [ ] `PRACTICE_CHECK_SECONDS=45` and `MOCK_HOLD_SECONDS=40` during judging, and `MOCK_REP_NUMBER` empty so nobody has to be awake
- [ ] Phone calls to the judges' countries allowed in Twilio's geo permissions
- [ ] Console login given to the judges in the private field, not in the repository
- [ ] `OPEN_DIALING=false`, and `GLOBAL_DAILY_CAP_CENTS` at a figure you can afford every day of judging
- [ ] Twilio balance topped up, with a low-balance alert
- [ ] Text description says it was built from scratch in December 2026

**Testing instructions, to edit**

> Call [number] and say: "Chase my refund for a billing dispute, and call the practice line." Say yes, then hang up. In about two minutes your phone rings and you are talking to Priya at Northwind Broadband, a practice business we built. Ask about your refund, then say goodbye. About a minute later I ring again: on the practice line, the day she promised comes at once. Say "no, it has not happened", then "yes". I call them back, and your phone rings with somebody new who already knows. No login is needed. To watch it on a screen, start at [address] instead.

**Description, to edit**

> **What it does.** Hold My Call waits on hold for you, and holds them to their word. Call it, say what you need in one breath, and hang up. It rings the business, works the menu with real keypresses, sits through the music and works out when a person has picked up. It says it is an automated assistant, says why you are calling, and rings your phone. You are joined, and it leaves.
>
> Then it does the part nobody else does for you. If the person said "the refund will reach you within five working days", it wrote down the words, the name and the date. When the day passes, it rings and asks if it happened. If it did not, it calls them back, waits again, and tells the next person exactly what was said, by whom, with the reference. You do not start again.
>
> **Who it is for.** Anyone who has been told "five working days" and heard nothing, and above all people who cannot spend an hour of a working day on hold to ask twice.
>
> **How it uses Twilio.** Conversation Relay listens and speaks on the call from you, the call to the business and the call that checks back. `sendDigits` works the menus. The relay hands over through its action URL to a Conference. Answering machine detection keeps your business off your voicemail. Call Recordings and Real-Time Transcription make the report. Claude reads unusual menus and the finished transcript; rules check every quote and work out every date.
>
> **What it will not do.** Pretend to be you, accept an offer, or give out a date of birth, password or card number.
