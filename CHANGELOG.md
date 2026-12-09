# What's new in Cue

What you can now do in Cue, and what works better, one entry per day, newest first. An agent writes each entry from the day's commits by the rules in [docs/changelog.md](docs/changelog.md).

## Tuesday, December 8, 2026

### Added

- Cue is available under the MIT license.
- Home lists work that finished since you looked, with its status.
- When an agent stops with an error, its work shows under Needs You so you can retry it or give it new direction.
- You can pause, resume or delete a schedule from the chat or Space it runs in.
- In Chrome, you can talk hands-free with a chat, a Space or Puck, with speech handled on your device.

### Better

- What needs you shows at once when you reload or restart Cue. Before, a reload could take 21 seconds.
- Work opens as a panel from Home, the rail or any chat or Space, and closes once you pick something. Before, it was a sidebar.
- A chat or Space opens its schedules in place of the conversation. Before, schedules had their own page.
- When you reply on Home, your words go unchanged to the work that needs you. Before, Puck rewrote them and could split them across work.
- A call fills the window with Puck, the topic and what Puck is saying. Before, it was a small bar.

### Fixed

- Installing stops at once unless you have Node 22.14 or a later 22, or Node 24 or later. Before, Node 20 could fail partway through.
- When this computer isn't signed in to Amp, you can sign in from your browser. Before, Cue said your saved work was unavailable.
- Work you archived or already answered in Amp leaves Needs You. Before, it stayed there.
- Home says when it couldn't check your work and offers Try Now. Before, it could say nothing needs you after a failed check.
- When Amp refuses a request, Home still loads your work. Before, a raw error filled Home.
