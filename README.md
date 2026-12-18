# Cue - a personal coordinator for AI work

> **Parked.** Cue was an experiment in how to better work with the output of many AI workstreams without drowning in it. I built it as an Amp client, and have stopped working on this version. It did get me what I needed: a clearer picture of what that tool should do, and a sense of which parts are worth building yourself.

## What I took from it

- **Funneling work through one coordinator fixes hunting, but creates a firehose.** Every item makes you reorient: What is this? What happened last? What's needed from me?
- **Two ideas mattered most: queuing and focus.** Separating when work is done from when it's shown to me made the firehose manageable. Taking one thing at a time, with everything I needed in one place and room to dig in or talk it through, made each call easier. The Key Elements below build on both.
- **The real gap is** ***distillation***. Turning a pile of agent work into either a *decision* I need to make or a *report* that it's done. That likely belongs with the agent that did the work rather than a separate layer, and I'd rather see platforms build it in.
- **Voice only works if it's effectively free.** You need to blab as much as you want without watching a meter. Hosted real-time voice bills by the minute. Running speech locally costs nothing, so you use it freely.
- **Much of what I was building, the platforms will/should absorb.** Reading thread history, polling, rate limits, delivering each answer exactly once: I was mostly rebuilding what Amp and others already have or soon will. That's not the best use of our time, especially when decent agent instructions already get you about 80% of the way there.

**Try it today:** [Coordinator instructions](docs/coordinator-instructions.md) are the instructions I use with Amp's Puck, cleaned up for anyone to copy. They cover protecting your attention, writing updates you can scan, and behaving well on voice calls. Paste them into Puck's instructions, or any coordinator's, and adjust to taste.

## What might be useful to you

- **The coordinator instructions** above, and the Key Elements below that they put into practice.
- **Local voice:** Parakeet for speech-to-text and Kokoro for speech.
- **Engine,** if you're building your own Amp client: finding questions across threads, sending each answer exactly once, surviving restarts. Use it as reference code, not a dependency.

## Where it was headed

`main` works as is. Next up would have been routing answers to the right agent (nearly done, on its own branch), proof and one-tap actions on each item, your own model subscriptions, voice onboarding, and Chat, Focus and Away modes.

<img width="600" alt="image" src="https://github.com/user-attachments/assets/622c7412-23d3-4704-8fe2-d8a9effcc817" />

## Get Started

Cue currently runs on [Amp](https://ampcode.com/), so you need an Amp account (a free account should work). You can use Cue as a Mac app (preferred) or in a browser. The Mac app needs macOS 26.2 or later.

**To install Cue as a Mac app,** paste this line in Terminal. It downloads what Cue needs, builds the app and opens it. Cue keeps its own copy of the code, so you don't clone the repo. See [what it installs](#install-the-mac-app).

```sh copy Copy Install Command
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/ClaytonFarr/cue/main/scripts/install.sh)"
```

**To develop Cue or run it in a browser,** clone this repo and build from there. See [Develop](#develop).

## Why

The limit on scaling good AI work isn't the agents. It's us, trying to keep up with them.

An exhausting amount of coordination lands on us - checking threads, rebuilding context, working out what needs our attention.

Agents work in parallel. We don't. Cue isn't a better way to browse the work. Rather, it takes the coordination off you.

It's an opinionated design for a personal coordinator that sits between you and the agents doing your work. It keeps track of the work, and it keeps track of you: what you're in the middle of, and what you've set aside.

Done isn't necessarily ready for you, so finished work waits until you're ready for it. Cue brings you one thing at a time, in the order that matters to you: the decision, and enough evidence to make it.

## Key Elements

<p><a href="docs/images/key-ideas-index.png"><img width="18%" src="docs/images/key-ideas-index.png" alt="Agents work in parallel. You don't. A coordinator keeps track of the work, and what matters most to you: Attention, Familiarity, Trust."></a> <a href="docs/images/key-ideas-attention-1.png"><img width="18%" src="docs/images/key-ideas-attention-1.png" alt="Protect Attention, 1 of 2: One surface for all your work, Structure is secondary, Done can wait."></a> <a href="docs/images/key-ideas-attention-2.png"><img width="18%" src="docs/images/key-ideas-attention-2.png" alt="Protect Attention, 2 of 2: One decision at a time, Always oriented, Just say it."></a> <a href="docs/images/key-ideas-familiar.png"><img width="18%" src="docs/images/key-ideas-familiar.png" alt="Make it Familiar: Real-time voice, Someone you know."></a> <a href="docs/images/key-ideas-trust.png"><img width="18%" src="docs/images/key-ideas-trust.png" alt="Earn Trust: Not now, not never; No false all-clears; Ask why, correct once."></a></p>

### Attention - what it takes off you

An orchestrator can direct and keep track of the work. A coordinator also keeps track of you.

1. **One surface for all your work.** One point of contact for every chat, every project and every orchestrator.
   - *Why:* no more making the rounds. Work comes to you, so you don't have to go where it lives.
2. **Structure is secondary.** Agents need projects and threads. You mostly don't. The structure is there when you want it, but you never have to file or maintain it.
   - *Why:* you file things so you don't lose them. If the coordinator keeps track, you don't need to.
3. **Done can wait.** Finished work waits, then comes back in the order that matters to you, not the order it finished.
   - *Why:* agents finish on their time, and you see the work on yours. Every completion that interrupts costs attention.
4. **One decision at a time.** The decision, the context and evidence to make it, with detail one step away.
   - *Why:* each call gets your full attention, and you decide instead of dig.
5. **Always oriented.** At each change of subject, you know what this is about and what it needs from you. After time away, you know what changed.
   - *Why:* no more "Where was I?" Switching context is where attention is lost.
6. **Just say it.** You give a direction in your own words. The coordinator carries it to every place it applies, and tells you where it went and whether it arrived.
   - *Why:* a hand-off you trust frees you for the next thing.

### Familiarity - the form it takes

The bet: you already know how to hand work to a person. Voice and a persona, as the defaults, let you use that.

1. **Real-time voice.** One stream, one thing at a time, in natural conversation. Visuals add support as needed. Text input and dictation work too.
   - *Why:* focus without breaking flow. You can't skim speech, so the coordinator has to work out what matters and lead with it.
2. **Someone you know.** The coordinator is a persona: a partner to talk to, not a window to type in.
   - *Why:* working together comes naturally. The habits you have with people apply: you talk naturally, expect it to remember, and hold it to what it took on.

### Trust - why you can let go

None of this works if you keep checking. The coordinator shows its work and keeps its word, so you can stop.

1. **Not now, not never.** What you set aside comes back when it matters.
   - *Why:* you can set it down without losing it.
2. **No false all-clears.** If it couldn't check something, it says so. "Nothing needs you" is not "I couldn't check".
   - *Why:* you can trust the quiet. Silence means something only if you know what it covers.
3. **Ask why, correct once.** You can see the source behind a summary and the reason behind the order. Correct either, and it sticks.
   - *Why:* you trust what you can test, and you don't have to fix the same thing twice.

## An Amp Client

The current version of Cue is built on [Amp](https://ampcode.com/). Amp offers great primitives, allows you to connect multiple LLMs/subs, has a free plan, and has a stellar team.

The elements above don't require a particular LLM or harness - but primitives like orchestrators with workers and cloud-based dev environments are hard to give up once you begin using them.

### Cue via Amp

- *Coordinator* = Amp's personal agent, Puck
- *Workers* = Amp Threads
- *Orchestrators* = Amp Spaces
- *Additional Structure* = Amp Projects
- *Helpful Infrastructure* = Cloud-based dev (Orbs, Mac Satellites)

### Amp Functionality

What Amp offers, as it appears in Cue.

✅ *In the client*

- **Puck** - your coordinator. You talk in one place and Cue keeps the context by subject. Puck shows the avatar you chose in Amp.
- **Chats** - start a chat and follow it live. Steer or interrupt a running turn, queue and edit messages, attach files, reply in text and use suggested replies. Pin, rename, archive and delete.
- **Spaces** - open a Space, post to it and follow its threads. Create, pin, archive and delete.
- **Projects** - Spaces and chats by project. Add, rename and archive.
- **Orbs** - start a chat in an Amp cloud sandbox, with or without a project.
- **Mac Runner** - start a chat on your Mac, in a folder you choose.
- **Model Switcher** - pick the model for a chat, and see who pays for it.
- **Boxes** - a view of your boxes, their apps and deploys.

↗️ *Through Amp*

- **Dialogs** - open the requesting thread in Amp to answer a dialog or check one Cue could not verify.
- **Amp pages** - Open in Amp opens a chat's page in Amp, with its Files, Terminal, Desktop, Huddle and sharing. Artifact links in a chat open in Amp.
- **Settings** - account, billing, Space and project settings open in Amp. You can also ask an agent to change a setting.
- **Ask in chat** - Ship and Review need no screen. You ask an agent.

🤔 *Not yet*

- **Multiplayer** - other people in your chats, mentions, notifications, Activity and Live Now.
- **Smaller gaps** - thread search, labels and snooze, cost and context use, and reactions and comments on Space posts.

Cue relies on some parts of Amp that Amp hasn't officially published, so an Amp update could break it. The [Capability Map](docs/capability-map.md) lists every capability, how Amp exposes it and whether Cue has it. [Amp Routes](docs/amp-routes.md) lists every call Cue makes to Amp, each marked CLI or unpublished, and why Cue needs the unpublished ones. `pnpm check:map` keeps both in step with the code.

### Custom Functionality

What Cue adds on top.

✅ *In the client*

- **Coordinator-first UX** - the screens and behavior behind the key elements above: what needs you, what's in play, hand-offs, and evidence beside each ask.
- **Local real-time voice** - calls and dictation run on speech models on your device: on your Mac in the Mac app and `pnpm dev`, and in Chrome when you run `pnpm dev` on another computer. A hosted real-time model such as GPT-Live bills by the minute. Here the voice layer costs nothing per minute, so you can use it freely.
- **Custom themes** - themes that can vary color, type and layout, in light and dark.
- **Mac app** - a thin native shell that installs with one command and keeps itself up to date.

🤔 *Later*

- **Malleable software** - Cue edits itself. You ask inside the app and an agent makes the change: a new theme, a new feature, or anything else. An early version is set aside in `shaper/` and is not part of the app.

## Install and Develop

### Install the Mac App

The install line in [Get Started](#get-started) checks what Cue needs and gets what is missing:

- Apple's Command Line Tools: it opens Apple's installer, and you run the line again when that finishes.
- Node and pnpm: it uses a Node on your Mac when one is 24, 25, 26 or 22.14 or later in 22.x, including Homebrew's. Otherwise it puts a private Node 24 in `~/.cue/node` that only Cue uses. Your Mac's own Node, PATH and shell setup don't change.
- The Amp CLI and its sign-in: it asks before it runs [Amp's installer](https://ampcode.com/install), then runs `amp login`. Amp's installer may add `~/.local/bin` to your shell profile.
- `uv`, for voice: it asks before it runs [uv's installer](https://docs.astral.sh/uv/), which may also add `~/.local/bin` to your shell profile. Cue runs without it, but with no voice (see Voice below).

Then it downloads Cue into `~/.cue/live`, builds the app, opens it and ends with a summary. Cue is `Cue.app` in `~/Applications` (in your home folder, not the main `/Applications`); Spotlight finds it. It runs a small local service while it is open and stops it when you quit, so you can close Terminal.

**Voice.** When `uv` is installed, setup uses it on Apple Silicon to install the voice software and any missing speech models (about 2.8 GB). The installer runs this setup. If you installed Cue before voice setup existed, choose **Settings > Voice > Set Up Voice** once. Setup checks cached models offline before downloading. If setup fails, you can still type. Retry in Settings > Voice. Calls and dictation do not install missing models. Talk on Home uses Puck and Amp billing, regardless of your agent choice for asks.

**Sign in.** Cue uses the Amp CLI's sign-in. If the sign-in later lapses, Cue shows Sign In with Amp: it opens Amp in your browser, and Cue continues by itself once you confirm. `amp login` in Terminal does the same. After you sign in to Amp as someone else, quit and reopen Cue.

**Update.** Scheduled checks are off by default. In Settings › Updates, choose Check Now or set a schedule under Check Every. When Settings or the foot of Work shows an update, press Update. If Cue asks you to run the install command again, use the same command to update the Mac app itself.

**Recovery exception:** If Cue starts without a confirmed Amp sign-in, it can check for and install a fix automatically, even with Check Every set to Never and installation set to Manually.

**If something fails.** The installer says what failed and which log to read, usually `~/.cue/logs/install.log`, whose end it shows. Fix what it names and run the line again; it is safe to run at any time. Once Cue is running, its log is `~/.cue/logs/server.log`.

**Uninstall.** Quit Cue and remove `~/Applications/Cue.app` and `~/.cue`. Voice models are in `~/.cache/huggingface/hub`. Cue may keep your Amp key in the Keychain: `security delete-generic-password -s cue -a access-token` removes it. The Amp CLI and `uv` stay; remove them as their sites describe.

Cue shows your own Amp account. It shows sample data only when you turn on a developer switch ([below](#sample-data-and-demo-states)).

### Develop

Before you change code, read [AGENTS.md](AGENTS.md) and the [docs](docs/README.md).

You need Node 24 (or 22.14 or later in 22.x, 25 or 26; not 20 or 23, because better-sqlite3 ships ready-built only for 22, 24, 25 and 26), pnpm 9.15.9 (`corepack enable pnpm`, or `npm install -g pnpm@9.15.9` on Node 25 and later), the Xcode Command Line Tools, the signed-in Amp CLI and, for voice, `uv`. To build and install the Mac app from a clone:

```sh copy Copy Commands
git clone https://github.com/ClaytonFarr/cue cue
cd cue
pnpm mac:install
```

`pnpm mac:update` in the clone pulls `main` and installs again. Both ways install the same Cue, from `~/.cue/live`.

To run the client without the Mac app:

```sh copy Copy Commands
pnpm install
pnpm dev
```

This runs the client against your Amp account at http://127.0.0.1:4318/. On a Mac it uses Mac voice, as the Mac app does (Apple Silicon and `uv`). On other computers, open it in desktop Google Chrome for voice: dictation, Talk and Read Aloud run in Chrome on your computer, with no Python needed. The first use asks before it adds Chrome's English pack, and the first call asks before it downloads 11 MB of turn-taking models; Settings › Voice offers larger, more accurate models. It uses the same sign-in as the Mac app: Sign In with Amp on the page, or `amp login` in Terminal. It keeps its own records in `~/.cue-dev`, apart from the Mac app's.

In an Amp orb, with no Mac:

```sh copy Copy Commands
bash .agents/setup
amp orb services ensure
```

This starts the developer preview and prints its URL. Only the orb's owner can open it, signed in to Amp, from the thread's Portal tab or in a browser tab. `scripts/check-portal.sh` checks both.

### Test the First Run Again

On a disposable test Mac only, these commands reset microphone permission, browser storage, preferences, drafts, voice packages and shared speech models. Do not use them on a daily profile.

```sh copy Copy Reset Commands
osascript -e 'quit app "Cue"'; sleep 2
tccutil reset Microphone com.cue.app
defaults delete com.cue.app 2>/dev/null
rm -rf ~/Library/WebKit/com.cue.app ~/Library/Caches/com.cue.app ~/Library/HTTPStorages/com.cue.app
rm -rf ~/.cue/live/voice/.venv ~/.cache/huggingface/hub/models--mlx-community--parakeet-tdt-0.6b-v3 ~/.cache/huggingface/hub/models--mlx-community--Kokoro-82M-bf16 ~/.cache/huggingface/xet
```

Then open Cue and run setup in Settings > Voice before Talk. The `tccutil` line works only while Cue is installed. The models are about 2.8 GB to download again. `~/.cache/huggingface/xet` is a download cache that other Hugging Face tools on the Mac share; they download again too.

### Sample Data and Demo States

Three developer switches show made-up data. All are off in a normal install, and none changes anything in Amp.

| Switch | What it shows | Turn on | Turn off |
| --- | --- | --- | --- |
| Developer preview | All of Cue on sample data, with no Amp account | In an orb: `bash .agents/setup`, then `amp orb services ensure` | `amp orb service stop client-preview` |
| Demo States | A flask button in the rail, above Settings, that opens a panel of startup, sign-in, Home, connection, Work, schedule and data-size cases | Add `"developer": true` to `settings.json` (or create it as `{"developer": true}`), then reload | Exit any state and choose Live Data, then remove the line and reload |
| Live Data \| Sample Data | At the top of the Demo States panel: the whole tab on made-up work, with no banner on the page | Choose Sample Data | Choose Live Data |

Exit in the panel leaves a state. While a state or Sample Data is on, the flask shows a dot. Sample Data also adds "· Sample Data" to its name. Demo States read your real work but refuse every write. The Mac app and `pnpm dev` never load the developer preview.

Where `settings.json` is:

- Mac app: `~/.cue/state/settings.json`
- `pnpm dev`: `~/.cue-dev/state/settings.json`
- Cue in an orb, run by `scripts/account-helper.mjs`: `~/.local/state/cue/app/state/settings.json`

## License

[MIT](LICENSE)
