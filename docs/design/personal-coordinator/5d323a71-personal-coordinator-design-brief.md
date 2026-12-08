# Design brief: a personal coordinator for AI work

## What we're making

A prototype that lets Clayton feel a new interaction model first hand: how one person directs, and stays oriented across, many streams of AI work. It runs on scripted dummy data with no real agent system behind it, as the thinnest web page that does the job. The point is a very tight loop: you build a slice, Clayton uses it, he reacts, you revise.

You have license to invent, and to disagree with this brief.

## How to read this brief

Tagged items have one of three standings. Untagged sections (moments, how to work, prototype constraints, scope) are working instructions: follow them, and raise any disagreement with Clayton before departing from them.

- **[Fixed]** A premise for this pass. Don't reopen it.
- **[Observed]** Clayton experienced this directly and it worked. Respect the effect. The form it took is not binding.
- **[Guess]** Current thinking, untested. Use it, change it or replace it.

Words:

- **The person** is the end user. **You** is the reader of this brief.
- **Coordinator:** the person's own agent, which sits between them and the work.
- **Conversation:** the person's exchange with the coordinator, spoken or typed.
- **Thread:** one piece of work an agent is doing. Other products call this a chat.
- **Orchestrator:** a thread that owns a goal and runs other threads toward it. The goal plus its threads is an **orchestrated effort**.
- **Project:** a grouping of efforts and threads. Sometimes only a label, sometimes tied to a real resource such as a repo.
- **Actor:** anyone who can take part in a thread. An actor is a person or a bot.
- **Bot:** a persistent agent with its own identity. A shared service, which handles one kind of task for a whole team, is a bot.
- **Topic:** a placeholder word for "the thing the person and coordinator are dealing with right now". See the working model.
- **Readout:** what the coordinator presents when it brings something to the person.

## North star

> We're exploring a better way for a person to direct and stay oriented across diverse work that AI is doing on their behalf.
>
> As that work spreads across conversations, parallel workers and ongoing responsibilities, the person becomes responsible for reconstructing context: what's happening, what changed, what's stalled, and what needs their judgment. The opportunity is to make the assistant carry more of that coordination burden, not simply offer a better way to browse it.
>
> The central design challenge is connecting awareness across the work with immersion in one discussion. New activity should remain available without continually interrupting you; supporting detail should be easy to examine without pulling you away from the conversation.
>
> Conversations, projects and workers are real parts of the underlying system, but they need not dictate the experience. We're not assuming a dashboard, activity feed or endless chat is the answer.

*(In this quote, "conversations" and "workers" mean threads, and "you" means the person.)*

## Where this comes from

The limiter in AI work is the person. Agents can produce far more parallel work than one head can track, and hopping between threads to keep up is exhausting.

**What Clayton has experienced [Observed]**

- Talking by voice to a coordinator while driving, across several projects in one conversation, worked far better than expected. The value came from what voice took away: one stream, one thing at a time, forced compression.
- The natural rhythm was a juggle. Talk one thing through, hand it off, and the hand-off frees attention for the next thing. Results come back later.
- Two behaviour changes made it work. The coordinator stopped interrupting itself when other work finished (work being done is separate from work being ready to discuss). And it opened every readout by saying which project and which question this was about.
- He then spent a day doing the same by typing into one coordinator conversation. Queuing and framing still helped.
- A single channel done badly is worse than many. A stream of mixed updates in one wall of text or speech adds to the problem.
- In voice, AI "listening" noises (mm-hm, yeah, ok) break the person's train of thought.
- The coordinator usually worked through orchestrators, and sometimes went straight to a single thread.
- He built himself a better sidebar for chats and projects, and found that what he wanted was not to need one.

**Nothing involving a designed screen has been tried.** Everything about what the person looks at is unexplored.

**What he suspects but hasn't tested [Guess]**

- The structure of the work matters to the agents but may barely matter to the person, like manually filing email or bookmarks.
- Being able to defer things, and trusting they'll come back, may be what lets a person stop organising and stop keeping everything in view.
- Conversations with the coordinator might start fresh by default. He's unsure how much a person should have to think about those conversations at all.
- A coordinator with a large on-screen presence and a talk-and-listen mode may suit the role better than a chat window. He felt this while driving, so he wasn't really looking at it. He's open on whether it should have a character.
- With a screen and more bandwidth, a person might want two lanes with the coordinator, split by domain, as a small deliberate context switch.
- The same compression layer might extend to a group.

## A working model

**The person ⇄ Coordinator ⇄ the work [Fixed]**

- **Coming to the person:** compress and frame. Name the decision and show just enough evidence to make it.
- **Going back to the work:** translate and direct. Carry the person's intent to the right place.

What separates the coordinator from an orchestrator: it keeps track of the person. It knows what they're trying to understand, decide or communicate right now, as well as the state of the work.

**What the coordinator may do [Guess]**

It routes, summarises and answers from what it knows. It starts work the person asked for and says where it sent it. It does not make the person's decisions for them. Whether it may decide small things alone, start work unprompted, or choose not to raise something is open.

**The work layer [Fixed]**

This is where agents do things. It persists, and its structure matters to the agents.

- Threads, some long-lived and some brief
- Orchestrators, each running an effort toward a goal with its own instructions and memory
- Projects, which group efforts and threads
- One-off threads and quick spikes, inside a project or outside any
- Ongoing responsibilities: scheduled or recurring work
- Actors: the work can be shared. Other people take part through coordinators of their own, and bots take part directly. Neither is part of this first pass.

**What the person deals with [Guess]**

The person needs some handle for "the thing we're dealing with now" that isn't the work structure. For example, the effort is "New onboarding flow", while what the person is dealing with is "which of these two layouts?". This brief uses the word **topic** for that handle, as a placeholder only. Its grain, whether it persists, and whether the person ever sees it as an object are all unknown. It may not need to exist as an object at all.

**The juggle [Observed]**

Even in one stream, the person carries several topics at once. The rhythm:

1. A topic comes up. The person raises it, or the coordinator does.
2. They talk it through until there's a direction or a decision.
3. The coordinator carries that to the work. The topic leaves the person's hands.
4. Their attention is free, so the next topic comes up.
5. Work finishes in the background and waits.
6. At a sensible moment the coordinator brings it back, framed.

Without effort, the person needs to tell apart:

- what we're discussing now
- what's being worked on
- what's ready for me
- what's blocked on me
- what I've parked

Whether these are states of an object, what they're called, and whether a screen lets the person hold more than one thing at once are open. In voice it was strictly one at a time.

**An open question: what is a conversation with the coordinator?**

Products differ. One gives a single unending conversation with all its history in view. Another lets the person start as many fresh ones as they like. Clayton's experience so far:

- Starting fresh is valuable. There's no noise from earlier, and since the coordinator's job is to orient him, he shouldn't need to scroll back.
- Sometimes he still wants to keep a conversation going, or see what was said. He suspects he'd want that less if he trusted everything was kept somewhere.
- What he may really want is no conversation management at all. The coordinator brings up the next thing, pulls in anything relevant, and he moves on.

Three things are easy to conflate:

- **What the person sees:** how much earlier exchange is in view, and how they get back to it.
- **What the coordinator carries:** what it needs in mind to pick up where things were left. Much of that may live in the work layer and be fetched when needed.
- **What the system stores:** the size and boundaries of the underlying conversation. This can be managed out of sight. It has cost implications (long real-time voice sessions get expensive), so the design shouldn't depend on one ever-growing conversation.

The question: does the person ever need to think of "my conversations with the coordinator" as things to keep, find and manage? If not, what gives them continuity and a way to look back?

## Needs the experience has to meet

Each is stated as an effect on the person. How it is met is open.

1. **The work comes to the person. [Fixed]** They understand and direct it without going to where it lives, including whatever they need to look at or try themselves. This does not have to mean a single chat column.
2. **Finished work doesn't cost attention until the person is ready. [Observed]** They're never pulled off what they're doing by routine completions, and never surprised later by something that had been waiting.
3. **What reaches the person is already distilled. [Observed]** When there's a decision, the readout is built around that decision.
4. **At every change of subject, the person is never unsure what this is about or what's wanted from them. [Observed]** In voice this was done by saying the project and the question up front. How it's carried on a screen is open, as is whether the project is the right anchor.
5. **Checking the detail doesn't cost the person their place. [Guess]** They can inspect a diff, a table, a diagram, two layouts, a live prototype or the raw thread, and getting back takes no effort. Where the detail appears is open.
6. **The person can let go. [Guess]** "Not now" is a first-class answer. Things can be parked until a time, an event or a lull, and the person believes they'll return. That includes things that were once important and have gone quiet.

## Voice

- **Real-time voice is a lead mode. [Fixed]** A live spoken conversation with natural turn-taking, like a phone call. The juggle must work by ear alone.
- **Dictation is a separate, simpler mode** (speak in, read the reply) and should exist alongside plain typing.
- **No backchannel sounds. The coordinator never talks over its own readout. The person can cut in at any time. [Observed]**
- Some things need eyes. How the coordinator handles a visual decision when there's no screen (describe it, hold it, ask to be looked at later) is open.
- What the screen is for, when there is one, is open. Exhibits and a sense of what's in play are the obvious candidates. They aren't the only ones.

## Analogs worth mining

People have long worked through one trusted conduit, such as a chief of staff, an executive assistant or an admiral's yeoman. What matters is what each practice achieves. Don't take the artefact as the interface.

| Practice | What it achieves |
|---|---|
| A running agenda both sides add to | A shared expectation of what's next |
| A decision memo, bottom line first | A decision that arrives ready to make |
| A tickler file, brought forward by date | A guarantee that deferred things return |
| A morning brief | Re-entry after time away |
| Gatekeeping | Judgment about what is worth an interruption |

These all come from one family. Look at others with different shapes: a dispatcher, the pass in a restaurant kitchen, a simultaneous interpreter, air traffic control, a caddie.

## Moments the prototype should let Clayton feel

1. **The juggle.** He discusses one thing, hands it off, moves to the next, and gets the first one back later. Other things land while he's mid-topic. This is the core.
2. **Arriving fresh.** Start of day, or back after hours away. What's in play, what changed, what needs him.
3. **Switching.** One topic ends or pauses and the next comes up.
4. **Deciding with evidence.** A decision that needs something visual. He inspects it, maybe digs to the raw work, and comes back.
5. **Thinking aloud and directing.** He rambles a direction. The coordinator turns it into instructions, says where it sent them, and he can correct the routing.
6. **Letting go and getting it back.** He parks something, and later it returns. The coordinator also raises something he hasn't touched in weeks.
7. **Returning to unfinished business.** Picking a half-finished matter back up hours or days later.
8. **Eyes off the screen.** The same juggle by real-time voice alone.
9. **Correcting the coordinator.** He tells it that it has his priorities wrong, and it sticks.

## Open questions

- **Awareness and immersion.** How present can waiting work be before it becomes interruption?
- **Interruption.** Is anything worth breaking in for? Assume yes for a rare class of thing. What defines it, and what does "a sensible moment" mean for everything else?
- **Compression and trust.** How does a person come to rely on summaries? How do they know when to check?
- **Trust in letting go.** What makes a person believe nothing is lost: seeing it, being able to ask, or experience of things reliably coming back? Any view of "everything" risks becoming the place people live.
- **What the person looks at.** Several topics in one undifferentiated transcript recreates the problem. One well-framed stream worked by voice and by typing. What is on screen?
- **Push and pull.** Some things the person asks about, some the coordinator raises. Who sets the order, and how does the person override it?
- **Structure.** Does the work structure recede for this person at all? When do they want it back, and how do they get to it?
- **What matters.** Relevance can be implicit (recently touched, in flight, just changed). Priority is told, asked for or inferred. How does the person see what the coordinator believes, and correct it?
- **Presence.** Does the coordinator have a body or character? Reason from what presence does: showing listening, speaking and thinking, and giving the eye somewhere to rest in voice.
- **One model or several.** Can one model hold across voice, typing and screen, or do they need to differ? Where?

## Failure modes we've seen

These are effects to avoid.

- The person has to scan to find what needs them.
- The person has to maintain structure so things don't get lost.
- Every completion costs attention.
- Coming back means reading everything that happened.
- Looking at detail loses the person's place.
- Suggestions aren't grounded in work actually in flight.

Forms that usually cause them: a dashboard as home, an activity feed, a sidebar tree as primary navigation, an undifferentiated transcript, a notification per completion. Use one only if you can show it avoids the failure.

## How to work

1. **Respond before building.** Say what you'd challenge in the working model, and list the forks: design questions with more than one good answer.
   - A fork about the model: does the person need a persistent "topic" at all, or only the next thing the coordinator raises?
   - A fork about the interface: is waiting work always visible, shown only between topics, or shown only when asked for?
2. **Build alternatives only where a fork matters.** Each alternative is a version of the whole juggle. How many you build follows from the forks you and Clayton agree need to be felt, with no target number. Propose the set and agree it with him before building. Where a fork can be a switch inside one version, do that in place of a separate build. For each alternative, say what it assumes matters most and what it costs. No variety for its own sake. If one approach is clearly right, say so and argue it.
3. **The first slice must be usable by real-time voice.**
4. **Clayton picks or merges.** Then extend the chosen one to the remaining moments.

## Prototype constraints

- **Thinnest thing that works.** A single web page is fine. Desktop browser. No phone or car layout yet.
- **Scripted, with a clock.** Work must land while Clayton is mid-topic, so the scenario needs simulated time, including at least one jump of hours or days. Include a hidden control to trigger events on demand (a thread finishes, something stalls, a scheduled check fires).
- **Voice by proxy.** He must be able to feel a live spoken conversation without paying for a real-time voice model.
  - Allowed: the browser's speech recognition and synthesis, speech models running locally, and an ordinary text model call if that makes replies feel right. Check with Clayton before anything needs an API key.
  - Not allowed: paid real-time voice services.
  - Targeting one browser is acceptable. It needs to feel live more than it needs to sound good.
  - Don't assume headphones. Clayton hasn't normally needed them. If the microphone hearing the coordinator's own voice becomes a problem, handle it another way.
- **Understanding can be faked.** Input can map to scripted branches. Off-script input needs a graceful fallback. The thinking-aloud moment needs either a model call or a tightly scripted example. Say which you chose.
- **Product-neutral.** Assume one generic agent system underneath, with the vocabulary in this brief.
- **Dummy data with real complexity.** See the example below.

## Example data

An illustration of the shape and complexity needed. Adapt it freely. The diagram uses the same example.

**The person:** the founder of a small software company.

| Project | Kind | Inside it |
|---|---|---|
| Product | Tied to a repo | Effort "New onboarding flow" with three threads: compare two layouts, update the build, check the preview. Effort "Annual billing bug". One-off thread: an export problem. |
| Marketing | A label only | Effort "Launch announcement" with a drafting thread and a launch-copy thread. One-off thread: launch images. Recurring: weekly signups check. |
| Finance | A label only | One-off threads: Q1 budget forecast, compare business insurance quotes. |
| Operations | A label only | Recurring: service health check. |
| Personal | A label only | Recurring: weekly training recap. One-off thread: chase a contractor. |
| (no project) | Spikes | "Could voice run locally?" and "What do model APIs cost now?" |
| Partner program | Dormant idea | Untouched for five weeks. |

Situations the data should contain:

| Situation | Example |
|---|---|
| A decision that needs a visual comparison | Product: two layouts for the onboarding flow |
| A finished result worth one sentence | Marketing: launch images exported |
| A thread blocked on the person | Product: the preview check can't run without something from them |
| A recurring check that found something | Marketing: signups from one channel tripled this week |
| Something that may be worth an interruption | Operations: payments are failing on the live service |
| Evidence that complicates the summary | Finance: the cheapest insurance quote has a much higher deductible |
| A direction that lands in two places | A pricing change that affects both the billing work and the launch copy |
| Something the person parked | Finance: "bring the budget forecast back Thursday" |
| A dormant item worth raising | Partner program |
| Work in flight with nothing to report | Product: the build update, still running |
| Two concerns inside one project | Product: the onboarding flow and the billing bug, discussed separately |

## Coming later

Likely to be introduced. Don't design for these, and don't make them hard.

- **Other people and bots.** The coordinator belongs to one person. Threads and projects may be shared with other people, who have coordinators of their own, and with bots. Whether other people ever deal with the person's coordinator directly is unknown. For now, the readout should already be able to say who asked for or decided something.
- **Two lanes.** One person splitting their coordinator by domain.
- **Several tools underneath.** One coordinator in front of more than one agent product.

## Out of scope

A real agent system, settings and onboarding. Views of the work layer can be stubs: only their existence and the way in and out matter.

## What good looks like

After a session in which the script jumps time at least once, Clayton:

- never had to go looking to find out what was going on
- always knew what was being asked of him and why
- handed something off and felt free to move on
- was never pulled away by routine work finishing, and never surprised by something that had been waiting
- checked a claim cheaply and picked up where he was
- caught the one summary that hid something
- corrected the coordinator once and saw it stick
- parked something and saw it come back
- kept the juggle moving by voice alone, and knew which things were being held until he had a screen
- felt less scattered than when he started

## Reference points

Signals from other products. None of them is the answer.

These notes record what Clayton noticed while using each product in November and December 2026. They are not a full or current account, and the products change quickly. If you want to lean on any detail beyond what is written here, look up the product's current documentation first. Don't work from memory.

- **Amp: Puck and Spaces.** A personal agent sits above per-goal orchestrators and can address an orchestrator or a single thread. The person can open several separate conversations with it. A "car mode" shows only a large, slightly odd character and offers talk-and-listen with no text. *Lesson:* this is where the single-stream juggle was first felt, and the talk-and-listen mode felt right for a coordinator.
- **OpenAI: Dot and its activity panel.** A personal agent with one continuous conversation, plus a separate panel listing its tasks: recurring checks, ones that need the person, ones in progress and finished ones. Each opens to a dated history. *Lessons:* status written as a plain first-person sentence, and the question stated right with the item. *Shortfall:* it's a separate place to browse, sorted by task, with no sense of what the person is in the middle of.
- **ChatGPT: suggestions on opening.** A few cards propose something to pick up, each with a reason and one next step. One was drawn from a specific recent piece of the person's work. The rest were generic, such as gathering receipts or a workout recap. *Lesson:* proposing a starting point on arrival helps only when it's grounded in work actually in flight.
- **Codex: the unified sidebar.** A left sidebar lists everything: pinned items, hand-made groups, a dozen project folders and a dozen recent chats, beside one transcript. Clayton maintains it by hand, and many entries are stale but stay in view because he's afraid of losing track of them. *Lesson:* this is the cost of putting structure first.
- **Notion: "A new shape for work"** (notion.com/a-new-shape-for-work). An essay arguing that teams will rely on shared, maintained agents that each handle one kind of task, which it calls factories, with personal agents handing work to them. *Lesson:* background for bots as actors in shared work. Not needed for the first pass.
- **Diagram (attached).** An illustration of the working model in two parts: who does what, including other people and bots, and the juggle over time. It draws the voice case: one conversation, one thing at a time, with rows named by effort for convenience. All three are open (see "What the person deals with" and the conversation question). Its labels (discussing, being worked on, waiting, parked, settled) are placeholders. "Waiting" shows only the ready-for-me case, and blocked-on-me is not drawn.
