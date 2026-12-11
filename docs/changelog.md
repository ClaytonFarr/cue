# Writing the changelog

[CHANGELOG.md](../CHANGELOG.md) tells someone who comes back to Cue what they can now do, or what works better, since their last visit. Each morning a scheduled agent writes the entries for the days since the last one, has a second agent check them, and publishes them to main without waiting for anyone. Each published entry then raises a review for Clayton in Cue.

Decided 2026-12-09: one dated file in the repo, written once a day from the commits, so pushes to main stay as they are. A "What's New" view in Cue may read this file later; it is not built.

## Find the days to write

- A day is midnight to midnight in America/Denver. Write one entry for each day from the day after the newest entry through yesterday. Work in a fresh worktree of origin/main, never in a checkout with other work in it.
- A day's tip is its last commit: `TZ=America/Denver git rev-list -1 --before='<next day> 00:00' origin/main`. Its baseline is the commit named on the `Covers:` line of `git log -1 --grep='^Covers: ' --format=%B HEAD`, so a second entry in one run starts where the first ended.
- The day's changes are `git log <baseline>..<tip>`, so a commit pushed after its day was written lands in the next entry. Read each commit's message, not only its subject.
- Test every claim against the code at the baseline and at the tip with `git show <commit>:<path>` or `git grep <pattern> <commit>`. A commit message can describe the code differently from what a person sees, so write what they see. For example, a commit said Work became a drawer, but a person still opens it beside the rail, so the change they notice is the new places to open it.
- Write nothing for a day with no change that passes "Choose what to keep".

## Choose what to keep

- Keep only big changes: ones a person coming back would notice or use in their first minutes in Cue, or that change what they must do. These are new abilities, how Cue is laid out, how fast it is, failures they would have hit, and the requirements for using Cue, such as supported versions.
- Leave out, even when a person would notice them: docs, tests, checks, refactors, renames, review rounds, small styling, icons, animation, developer-only tools (Demo States, Sample Data, test copies) and install details that do not change what a person must do.
- Leave out a failure the baseline did not have: nobody who used Cue ever hit it.
- Also leave out keyboard shortcuts, opt-in settings and changes a person sees only at first run, except install and sign-in.
- Each bullet is one place's gains for the day in one section: group what changed for one place or step, such as install, sign-in, **Needs You** or **Talk**, into one bullet for its fixes and one for its other gains, each naming its one to three biggest gains, such as "**Needs You** work shows a recommendation, answers and report tables." A place gets at most one bullet in each section. A gain that two places share gets one bullet that names both.
- Keep at most 8 bullets, not counting "Before you update". Over 8, drop the bullets the fewest people would notice. Never add a bullet to fill an entry.

## Pick the section with a strict test

- **Added:** the place or thing that starts the bullet did not exist at the baseline in any form, anywhere in Cue.
- **Better:** it existed at the baseline, in any form, and now does more or works better, faster, more simply or in more places. Anything new on a place that existed is Better.
- **Fixed:** it existed at the baseline, and every gain in the bullet is something that failed, gave a wrong result or showed an error and now works. A new screen for a case that used to fail is Fixed.
- **Before you update:** each step the day's changes need from a person beyond pressing Update, such as run the install line again, sign in again, allow a permission again, move to a supported version or check for updates by hand. A bullet here can end with where to look, as in ": see Check Every in **Settings**". Name exact versions as the code checks them. This section comes first and is left out when empty.

## Order by the user's life cycle

In each section, in this order: install and sign-in; Home and seeing your work; finding and opening work, then schedules; replying to and directing work; Talk and voice; Settings; anything else.

## Name Cue's places

Bold is for places a person can find in Cue and for **Puck**, and for nothing else. The places are: **Home**, the main screen; **Puck**, the assistant you ask on **Home**; **Needs You**, **Finished Since You Looked** and **Done**, sections on **Home**; **What's in Play**, a panel over **Home**; **Work**, a panel at the left; **Talk**, which fills the window; and **Boxes** and **Settings**, screens in the bar at the left. A call is always **Talk**, never "call" or "Talk mode". Write a name exactly as listed, with no added words such as "hands-free".

The first release entry says where each place is. A later entry does not say again where a place is. A bullet that adds or renames a place says where it is.

Everything else stays plain: schedules, dictation, chats and Spaces, Settings options, and buttons, which are written as "the Already Handled button". Use no italics. Write "work" in lower case for a person's own chats and Spaces. Add a place to this list, with where it is, only when a day adds or renames a part of Cue with its own name and its own screen, section, panel or mode, using the name the UI shows.

## Write one-line bullets

- Write each bullet as a statement that starts with the place or thing that changed, then what it now does: "**Work** opens from any chat or Space". Do not write commands such as "Open Work", and do not open with filler such as "You can", "Cue now" or "There is".
- Each bullet is one sentence of at most 65 characters without the bold marks. Write the draft to a file outside the worktree and measure it after every edit: `sed 's/\*\*//g' <draft> | awk '/^- /{print length-2": "$0}'`.
- For Better and Fixed, when the outcome alone does not show the gain, end with ", instead of" and what happened before: "Sign-in shows when you're signed out, instead of an error." Do not use "not", "no longer" or "Before" for this.
- Leave out numbers that differ by person or machine, such as load times or counts from one account: "loads faster", not "loads in 2 seconds". Fixed requirements stay exact, written in words: "Node 22.14 or a later Node 22", not "22.14+".
- End each bullet with a period. Call what shows under **Needs You** "work", never "items" or "asks".
- Use only words the UI shows or a person uses for their own work. Check each label in the UI code. Never name a thing with an internal term such as ask, question, triage, catch-up, helper, leg, drawer, rail, run or token, or with code names and SHAs.
- Use no dashes (– or —), semicolons or parentheses; hyphenated words are fine.

## Check before publishing

When the draft is ready, start a subagent with fresh context. Give it this file, the worktree path, the day's commit list, the baseline and tip commits and the draft. Ask it to report per bullet whether it passes each rule above, with code at the baseline and the tip as the evidence for its section, and a corrected version, within the rules, when it fails. Ask it also to name any place that has a change that passes "Choose what to keep" and no bullet, and any step a person must take that has no "Before you update" bullet, or to say none.

Fix what it reports, adding a left-out change only if it passes "Choose what to keep", then have it check the new draft once more, and add no bullets after that second check. Drop a bullet when the checker still disputes its claim; for its section and wording, use the checker's version.

## Publish

- Put each entry at the top of CHANGELOG.md, under the intro, newest first, as `## <Weekday>, <Month> <D>, <YYYY>` (for example `## Wednesday, December 9, 2026`), with `### Before you update`, `### Added`, `### Better` and `### Fixed` in that order and only the sections that have bullets.
- Do not edit earlier entries, except one that Clayton asks to revise. Never edit the first release entry, "Tuesday, December 8, 2026: First release", at the end of the file, unless Clayton asks. It says what Cue is, where its places are and what it needs, and every later entry is an update to it. The section names, the bullet cap and the one-bullet rule do not apply to it.
- Make one commit per entry, "Changelog: <Month D>". It changes CHANGELOG.md, and this file only to add or rename a place. Put `Covers: <tip SHA>` on its own line in the message, and name any bullets the checker made you drop. Push with `git push origin HEAD:main`; if the push is refused, fetch, rebase and push again, up to three times, then say what failed.

## Raise the review

Publishing does not wait for Clayton, but each entry needs his review, so it must not be easy to miss.

- For each entry the run published, start a new thread in this project with `create_thread`, titled "Changelog review: <Weekday, Month D>". Tell that thread to show Clayton the entry, ask "The changelog for <Weekday, Month D> is published. Does it read right?", and set its status as waiting on input. When he asks for changes, it edits that entry by these rules, pushes a commit "Changelog: revise <Month D>" that changes only CHANGELOG.md and has no `Covers:` line, shows the changed bullets and asks again. When he says it reads right, it ends with one line and no question.
- Cue's Needs You shows each review thread until Clayton replies in it or archives it (I: Cue reads Amp's waiting flag, not yet observed for a review thread). Each entry has its own thread, so a later run never settles an earlier review.
- The run itself ends with one line naming the entries it published and their review threads, or saying it wrote nothing, and asks nothing.
