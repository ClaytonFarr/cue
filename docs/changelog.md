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

- Keep only big changes: ones a person coming back would notice or use in their first minutes in Cue, or that change what they must do. These are new abilities, how Cue is laid out, how fast it is, failures they would have hit, and the terms or requirements for getting and using Cue (license, supported versions).
- Leave out docs, tests, checks, refactors, renames, review rounds, small styling, icons, animation, developer-only tools (Demo States, Sample Data, test copies) and install details that do not change what a person must do.
- Leave out a failure the baseline did not have: nobody who used Cue ever hit it.
- Each bullet is one change: one thing the person can now do or sees differently. Merge the commits behind it into one bullet. Split a bullet that names two unrelated changes; several actions or places of one change stay in one bullet, such as "pause, resume or delete".
- Keep at most 20 bullets. Never add a bullet to fill an entry.

## Pick the section with a strict test

- **Added:** the capability did not exist at the baseline in any form, anywhere in Cue.
- **Better:** the capability existed at the baseline, in any form, and now works better, faster, more simply or in more places, such as an existing feature that now also works in Chrome.
- **Fixed:** the capability existed at the baseline and failed, gave a wrong result or showed an error. It now works. A new screen for a case that used to fail is Fixed.

## Order by the user's life cycle

In each section, in this order: install, license and sign-in; Home and seeing your work; finding and opening work, then schedules; replying to and directing work; Talk and voice; Settings; anything else.

## Name Cue's features

The features are exactly these: **Home**, **Needs You**, **Finished Since You Looked**, **Done**, **What's in Play**, **Work**, **Talk**, **Puck**, **Boxes** and **Settings**. Bold one every time a bullet uses it, with no added words such as "hands-free" or "real-time". A call is always **Talk**, never "call" or "Talk mode".

Everything else stays plain, even when it has a label: schedules, dictation, chats and Spaces, Settings options such as More Accurate, and buttons such as Try Now. Write "work" in lower case for a person's own chats and Spaces. Add to the list only when a day adds or renames a part of Cue with its own name in the UI and its own place or view, such as an item in the rail, a section of Home or a mode with its own view, and use the name the UI shows.

## Write one-line bullets

- Write each bullet as a statement that starts with the feature or thing that changed, then what it now does: "**Work** opens from any chat or Space". Do not write commands such as "Open Work", and do not open with filler such as "You can", "Cue now" or "There is".
- Each bullet is one sentence of at most 65 characters without the bold marks. Write the draft to a file and measure it after every edit: `sed 's/\*\*//g' <draft> | awk '/^- /{print length-2": "$0}'`.
- For Better and Fixed, when the outcome alone does not show the gain, end with ", instead of" and what happened before: "Sign-in shows when you're signed out, instead of an error." Do not use "not", "no longer" or "Before" for this.
- Leave out numbers that differ by person or machine, such as load times or counts from one account: "loads faster", not "loads in 2 seconds" Fixed requirements stay exact, written in words: "Node 22.14 or later", not "22.14+".
- End each bullet with a period. Call what shows under **Needs You** "work", never "items" or "asks".
- Use only words the UI shows or a person uses for their own work. Check each label in the UI code. Never name a thing with an internal term such as ask, question, triage, catch-up, helper, leg, drawer, rail, run or token, or with code names and SHAs.
- Use no dashes (– or —), semicolons or parentheses; hyphenated words are fine.

## Check before publishing

When the draft is ready, start a subagent with fresh context. Give it this file, the repository path, the day's commit list, the baseline commit and the draft. Ask it to report per bullet whether it passes each rule above, with code at the baseline and the tip as the evidence for its section, and a corrected version, within the rules, when it fails. Ask it also to list changes the draft leaves out that pass "Choose what to keep", or to say none.

Fix what it reports, adding a left-out change only if it passes "Choose what to keep", then have it check the new draft once more, and add no bullets after that second check. Drop a bullet when the checker still disputes its section or its claim; for wording, use the checker's version.

## Publish

- Put each entry at the top of CHANGELOG.md, under the intro, newest first, as `## <Weekday>, <Month> <D>, <YYYY>` (for example `## Tuesday, December 8, 2026`), with `### Added`, `### Better` and `### Fixed` in that order and only the sections that have bullets.
- Do not edit earlier entries, except one that Clayton asks to revise.
- Make one commit per entry, "Changelog: <Month D>". It changes CHANGELOG.md, and this file only to add or rename a feature. Put `Covers: <tip SHA>` on its own line in the message, and name any bullets the checker made you drop. Push with `git push origin HEAD:main`; if the push is refused, fetch, rebase and push again, up to three times, then say what failed.

## Raise the review

Publishing does not wait for Clayton, but each entry needs his review, so it must not be easy to miss.

- For each entry the run published, start a new top-level thread in this project with `create_thread`, titled "Changelog review: <Weekday, Month D>". Tell that thread to show Clayton the entry, ask "The changelog for <Weekday, Month D> is published. Does it read right?", and set its status as waiting on input. When he asks for changes, it edits that entry by these rules, pushes a commit "Changelog: revise <Month D>" that changes only CHANGELOG.md, shows the changed bullets and asks again. When he says it reads right, it ends with one line and no question.
- Cue's Needs You shows each review thread until Clayton replies in it or archives it (I: Cue reads Amp's waiting flag, not yet observed for a review thread). Each entry has its own thread, so a later run never settles an earlier review.
- The run itself ends with one line naming the entries it published and their review threads, or saying it wrote nothing, and asks nothing.
