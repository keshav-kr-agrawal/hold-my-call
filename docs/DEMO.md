# The video

Under three minutes; judges may stop watching there. The hackathon page asks for a live call working in the first 10 to 15 seconds, a script written beforehand, and no setup, loading or dead air. Team story goes in the written description, not here.

The video has one idea: **it keeps calling until they do what they said.** Holding is how it gets there.

**Before the shoot**

- Run the errand once, so the menu path is learned and the keys come quickly.
- Set `MOCK_HOLD_SECONDS=40`. Cut the hold down in the edit, with the timer in view so nobody is misled.
- For a human voice, set `MOCK_REP_NUMBER` to a second phone and use the lines below. Otherwise the practice line plays both people.
- Open the report on the laptop. It follows the call live and moves on to the second call by itself. Hide the password and real phone numbers.
- Record sound from the handset. The hold music in this repository is original, so it is safe to use.

| Time | Picture | Words |
|---|---|---|
| 0:00 | Your phone, already ringing. You pick up | Phone: "Priya at Northwind Broadband told you: *the refund will reach you within five working days*. Has it happened?" You: "No." Phone: "Shall I ring them now?" |
| 0:14 | Title: **Hold My Call** | "This is an agent that waits on hold for you, and holds them to their word. Here is how it knew." |
| 0:22 | You dial. It reads the errand back. You say yes and hang up | "Chase my refund, and call the practice line." |
| 0:40 | The live report. Menu lines arrive, a key is pressed, the hold timer runs | "It hears the menu, presses the keys, and sits through the music." |
| 1:00 | Your phone rings and you are joined. **Do not talk over this** | Phone: "A person just picked up at Northwind Broadband. Connecting you now." |
| 1:20 | The pink slip: reference number, then the promise with her name and the date | "It wrote down what she promised, who she was, and when it was due." |
| 1:35 | The NOT KEPT stamp. The second call's hold timer | "The day came. No refund. So it called back." |
| 1:45 | The second representative hears it. **The moment of the film. Leave it alone** | Assistant: "On Tuesday, Priya on your team told them, and I quote..." |
| 2:05 | You pick up. "You do not need to start again." | Nothing |
| 2:20 | You, to camera, then `docs/images/how-it-works.png` | "Conversation Relay listens and speaks on all three calls, `sendDigits` works the menu, and a conference joins you. Claude reads the hard parts; code checks every quote and date. It is for anyone who has been told *five working days*." |
| 2:45 | The number to dial, and "say: chase my refund, call the practice line". Stop | |

Say that Northwind is a practice business, and that on the practice line the day comes a minute later.

**If people play the representatives**

1. Priya: "Hello, you are through to billing, this is Priya. How can I help?" When told someone is joining: "Sure, I'll wait." To the customer: "I have raised it with the payments team, and the refund will reach you within five working days. Your reference number is N W 4 4 7 1 9."
2. Daniel, on the second call: "Hello, billing, this is Daniel." After the quote: "I can see it on that reference, and I am sorry. I will wait for them." To the customer: "You do not need to start again. It will be done by the end of tomorrow."
