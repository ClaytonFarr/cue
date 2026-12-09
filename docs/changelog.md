# Writing the changelog

[CHANGELOG.md](../CHANGELOG.md) tells someone who comes back to Cue what they can now do, or what works better, since their last visit. Each morning a scheduled agent writes the entries for the days since the last one, has a second agent check them, and publishes them to main without waiting for anyone. It then offers the newest entry to Clayton for an optional review.

Decided 2026-12-09: one dated file in the repo, written once a day from the commits, so pushes to main stay as they are. A "What's New" view in Cue may read this file later; it is not built.

## Find the days to write

- A day is midnight to midnight in America/Denver. Write one entry for each day from the day after the newest entry through yesterday. Work in a fresh worktree of origin/main, never in a checkout with other work in it.
- A day's tip is its last commit: `TZ=America/Denver git rev-list -1 --before='<next day> 00:00' origin/main`. Its baseline is the `Covers:` commit at the end of the newest "Changelog:" commit message. Before the first entry, the baseline is 892fbbc ("Cue: first public version").
- The day's changes are `git log <baseline>..<tip>`, so a commit pushed after its day was written lands in the next entry. Read each commit's message, not only its subject.
- Test every claim against the baseline tree with `git show <baseline>:<path>` or `git grep <pattern> <baseline>`, and against the commit message, which often says what happened before.
- Write nothing for a day with no change a person would notice.

## Choose what to keep

- Keep a change when a person coming back would notice it or use it in their first minutes in Cue, or when it changes what they must do: new abilities, how Cue is laid out, how fast it is, failures they would have hit, and the terms or requirements for getting and using Cue (license, supported versions).
- Leave out docs, tests, checks, refactors, renames, review rounds, small styling, icons, animation, developer-only tools (Demo States, Sample Data, test copies) and install details that do not change what a person must do.
- Leave out a failure the baseline did not have: nobody who used Cue ever hit it. Check when the failure started before you call something Fixed.
- Merge the commits of one change into one bullet. Split a bullet that makes two separate claims, and never let two bullets describe the same change.
- Keep at most 15 bullets; a quiet day may have one. On a bigger day, keep the changes a returning person would notice first.

## Pick the section with a strict test

- **Added:** the capability did not exist at the baseline in any form.
- **Better:** the capability existed at the baseline and now works better or more simply.
- **Fixed:** the capability existed at the baseline and failed, gave a wrong result or showed an error. It now works.
- If the baseline had any form of the capability, the bullet is not Added. A new screen for a case that used to fail is Fixed, not Added.
- A capability is what the person can do where they use Cue: something new to Chrome, or to the Mac app, counts as Added there.

## Order by the user's life cycle

In each section, in this order: install, license and sign-in; Home and seeing your work; finding and opening work (Work, schedules); replying to and directing work; Talk and voice; Settings.

## Write clean, clear and concise bullets

- Say what the person can now do or sees, starting from them: "You can sign in to Amp from your browser", not "Sign-in moved to the browser".
- For Better and Fixed, say what was different before, when that shows the gain: "Before, it took up to 21 seconds."
- One short sentence per bullet, two at most. Cut every word that does not change the meaning. Use no dashes (– or —), semicolons or parentheses; hyphenated words are fine.
- Use only the words a person sees in Cue, such as Needs You, Done and Work, or uses for their own work. Never use internal terms such as ask, question, triage, catch-up, New mark, helper, leg, drawer, token or commit names. Check a label in the UI code before you use it.
- Each bullet must make sense alone to someone who has not read the commits.

## Check before publishing

When the draft is ready, start a subagent with fresh context. Give it this file, the repository path, the day's commit list, the baseline commit and the draft, and ask it to report per bullet:

- whether the section passes the strict test, with the evidence (a baseline file or a commit message);
- whether the claim is true at the tip;
- whether the wording is clean, clear and concise by the rules above, with a shorter or plainer version when it is not;
- whether the bullet is in life-cycle order;

and to list big changes a person would notice that the draft leaves out. Fix what it reports, then have it check the new draft once more, and add no bullets after that second check. Drop a bullet when the checker still disputes its section or its claim; for wording, use the checker's version.

## Publish

- Put each entry at the top of CHANGELOG.md, under the intro, newest first, as `## <Weekday>, <Month> <D>, <YYYY>` (for example `## Tuesday, December 8, 2026`), with `### Added`, `### Better` and `### Fixed` in that order and only the sections that have bullets.
- Do not edit earlier entries, except one that Clayton asks to revise.
- Make one commit per entry, "Changelog: <Month D>", that changes only CHANGELOG.md. End its message with `Covers: <tip SHA>`, and name any bullets the checker made you drop. Push with `git push origin HEAD:main`; if the push is refused, fetch, rebase and push again, up to three times, then say what failed.

## Offer the review

Start every run by setting a thread status that is not waiting on input, so an earlier review is not carried onto this run's reply.

- When the run published an entry, end with the entry and one question: "The changelog for <Weekday, Month D> is published. Want any changes?" Then set the status as waiting on input. Cue's Needs You shows the thread as something that needs Clayton (I: Cue reads Amp's waiting flag, not yet observed for a scheduled run). Nothing waits on his answer, and an unanswered review stays one item until he replies or the next entry replaces it.
- When the run wrote nothing, say so in one line and ask nothing.
- When Clayton replies with changes, edit the entry he names, else the one in the question he answered, keep it to these rules, and push a commit "Changelog: revise <Month D>" that changes only CHANGELOG.md. End with the changed bullets, and ask nothing.
