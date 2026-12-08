# Prior art

Status 2026-11-28. What other products and research teach about Shaper, kept for future decisions. Decisions themselves are in the [build plan](build-plan.md) and the [Shaper doc](shaper.md).

Marks: **D** documented by the vendor or author, **O** observed by us or by a named third party, **I** inferred or untested.

## The minimal core

Every product that lets an agent change an app has the same five parts. Everything else (element picking, voice, per-user copies, sharing upstream) sits on top.

1. **Code in version control.** Git, or something like it (Replit, Lovable, Bolt, VibeSDK, Dyad, Shelley, Val Town).
2. **A draft that is not the live app.** The live app changes only on an explicit step.
3. **A preview of the draft.**
4. **A shaping agent with a narrow contract.** It edits the draft; the surrounding system owns snapshots, ship and rollback.
5. **A way back that does not need the shaped app.** Old builds, restore points, host rollback.

Shaper has all five, built and parked: Git worktree drafts with a snapshot commit per turn (`shaper/adapters/git-worktree.ts`), a dev-server preview per draft (`shaper/app/local.ts`, set aside), our agent with gates (`shaper/core/agent.ts`, `shaper/adapters/gates.ts`), ship as a merge, and the last-good build on port 4316 (`server/deploy.ts`, still in the app).

## Lessons by topic

### Malleable software

- **Ink & Switch** (malleable software essay, Patchwork): AI code generation helps only inside an environment that gives version control, persistence and sharing. An AI collaborator proposes on a branch; history shows who changed what. Geoffrey Litt: the hard part is now fork maintenance, including data schemas.
- **Classic tools** (Smalltalk, HyperCard, Emacs): a gentle slope from use to creation, but a live image that edits itself can break itself. We edit a draft copy instead.
- **Research for end users** (Jelly, MorphGUI, Gradual Generation, Interface Quilt): non-developers do better with a constrained, inspectable layer (a data model, owner-marked variation points, patches) than with raw source. Pointing at a component, then saying what to change, works for them.
- **Adaptive interfaces** (Findlater and McGrenere 2004, 2010; Gajos 2008): people prefer changes they control; system suggestions that a person accepts raise satisfaction; unpredictable automatic changes disturb people.

### Agents that shape themselves and keep up with upstream

- **Shelley** (exe.dev, Apache-2.0): the closest match. A skill clones its own source to a `custom` branch, commits each change with its motive, builds, runs the tests it touched, then offers try or install. On each release it rebases the customizations. It leaves sign-in and sandboxing to the host.
- **Pi** (Earendil): a minimal agent that shapes itself through extensions that hot-reload, so there is no fork of the core to maintain. It ships its manual for the agent to read. Sessions are trees. Extensions run with full rights.
- **GitSpace** (inKibra): the app is a project inside itself. On upstream releases, the agent explains what changed for you, merges using your branch's goals and journal, runs checks, and asks before launch. The worst case is a clean merge that still breaks behavior.
- **Fork practice** (Cohere vLLM fork, T3 Code fork, "personal distro", AIWG): merge with real merge commits; a written conflict rule; one check per customization; a ledger saying which patches are temporary, permanent or meant for upstream; an agent that judges "general or personal" before proposing a change upstream.

### App builders: drafts, preview, rollback

- **Lovable:** each draft has its own chat and preview. Revert restores code only. Drafts that share the live backend change live data at once, and secrets are live.
- **Replit:** checkpoints include the dev database; the agent never gets production data.
- **Cloudflare VibeSDK** (MIT): the agent has tools and no shell; a restore is a new commit, never a rewrite.
- **Freestyle:** deploy only from a commit, so you know which version broke.
- **Dyad, Onlook, Orca, stagewise:** the editing tool and the agent have come apart. Serious open tools now let you bring your own agent and plan, and keep the agent off the real folder (worktrees). stagewise's hosted accounts shut down; don't depend on one vendor's account.
- Lesson: code and data are separate tracks. Say what a snapshot covers. Give drafts their own data where the app has data.

### Element picking

- **Agentation, React Grab, Tencil, Orca:** the element-context format is the agent-agnostic part; each agent is an adapter. Two-way status on the picked element (acknowledged, working, done, question) is a strong UX. Source hints come from framework-specific detectors.

### Personal copies and updates

- **Papr Work** (AGPL; read for ideas only): a linked copy per person that records its base version; one writer per app; changes go back as proposals; updates use a three-way merge from the base and ask per file on conflict; data-shape files are "pick one", never merged; the share sheet names whose API keys the app runs on.
- **Themes** (WordPress child themes, Shopify, Salesforce Storefront Next): changes survive updates when they sit at extension points; every copy needs its base version; data-shape changes break automatic updates and need a migration.
- **Platforms that closed** (Glitch hosting, Val Town on 10 January 2027, Arc Boosts sharing, Google Opal): when the platform owns the code, the shaping dies with it. A user's version must be plain Git they can take away.

### Intent

- **Reason** (ClaytonFarr/reason, private): a connected record of choices and reasons, each with source, scope, approval state and history. Rules to reuse: inferred choices need the owner's confirmation; shipped behavior does not by itself establish intent; recording a proposal does not approve it; AI can propose but cannot silently change what the product should be.
- **Spec tools** (GitHub Spec Kit, Kiro, Tessl) and a study of spec-driven development (arXiv 2608.25202): intent stated only in chat is lost; specs full of implementation detail decay; the main gain is clarifying intent before delegating.
- **Amp:** threads hold the full intent; Spaces take a Goal. Users wrote lazy goals for Handoff, so the model should gather context and the person should confirm the goal.

## Agent design

### Two ways to build the agent

| | Our own loop on raw APIs | Our agent on a vendor engine |
| --- | --- | --- |
| Prompt, tools, gates | Full control | High: Claude Agent SDK takes a custom system prompt, custom tools (built-ins can be removed) and a `canUseTool` gate (D); Codex app server takes instructions and approval requests; its client-run tools are experimental (D) |
| Chat record | Ours | Ours, if we record every event as it streams; the engine also keeps local files |
| Paid by a Claude plan | No (D) | Yes, Claude Agent SDK only: it draws from plan limits (D) |
| Paid by a ChatGPT plan | Yes for open-source or local apps, through Sign in with ChatGPT (D) | Yes, Codex app server (D) |
| Work to build | Most | One adapter per engine |
| Switch vendor mid-draft | Easy | At a turn boundary only (Codex refuses to resume another provider's thread, D) |

Chosen: the right column, with the left as the path out. See the [build plan](build-plan.md#agent-design-decided-2026-11-28).

### Paying

- **Claude plan:** only through Claude Code, which the Agent SDK runs (D, Anthropic help article 15036540). Other developers may not offer Claude sign-in. Max, Ultra and Team include monthly API credits ($100, $200, and up to $500 pooled), used only with a key from the linked Console org; Pro has none (D, Help Center "Monthly API credits for Max, Ultra, and Team plans").
- **ChatGPT plan:** open-source and locally hosted apps may use it for Responses API calls through Sign in with ChatGPT (D). Hosted or paid products need OpenAI's partner program (D).
- Both vendors changed subscription rules in 2026 (D). Owning the record and the tools keeps a forced switch cheap.

### Where the agent's parts live

- **Amp:** the loop and the chat live on Amp's servers; only the tools run on the orb, runner or box (D for orbs; I for runners). The chat survives the machine.
- **Vendor engines:** loop, tools and chat files all sit on the machine that runs them (D). The chat survives only if that disk does, unless something copies it out (Claude Agent SDK has a session store for this, D).
- The loop does not have to sit with the tools: it needs only the model API and a way to call tools. Splitting them is easiest with our own loop (I).

### ACP

- An optional adapter later for outside agents, not core. Amp skipped it: a protocol "could limit our ability to change and improve the product" (Quinn Slack, October 2025, D).

## Market

- **Creating apps** is large and consolidating (Lovable, Replit, Base44), but consumer retention is weak: projects are one-off, and several consumer products pivoted or closed (Wabi, Google Opal).
- **End users shaping a finished product** exists only in pieces: overlay SDKs (Usivity, Yeets, Vesper) change presentation only, inside zones the maker allows; Papr Work runs linked copies with proposals for small team apps; Shelley and GitSpace do the deep loop for developers.
- **Vertical foundations** (Taskro, Blissed, Rely, Omnie): white-label trade apps with prompting on top exist. None found lets the maker's clients shape their own copy and keep the maker's updates.
- **Self-onboarding** (Airtable Omni, Notion, Wabi 2.0): ask the goal once, infer the rest, propose rather than change silently, keep the core stable.
- Judgment: the likely edge is reconciliation with intent - personal changes recorded with what they were for and a check, kept working through the maker's updates. The likely first buyer is a maker or a team, not a consumer. The assumption most likely to change this: whether end users ask for changes often enough to matter.

## Open questions

- What is the lightest constrained layer that non-developer users would actually use?
- How does a personal copy share data with the upstream version when schemas diverge? Nobody has solved this.
- Which reasoning each vendor returns for the chat record (full, summary or encrypted).
