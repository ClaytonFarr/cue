# Design system

Status 2026-11-30 (after UI pass 4, the type and icon pass, the Amp palette pass, and the theme accent and lighter steps). The client's look: design tokens in Amp's seven color themes, each following the system's light and dark mode. Code: [`ui/app.css`](../ui/app.css) (tokens, base controls, shared row), [`ui/lib/theme.svelte.ts`](../ui/lib/theme.svelte.ts) (which theme shows), [`ui/components/Icon.svelte`](../ui/components/Icon.svelte) (icons).

## Direction (decided)

- Restrained editorial UI: structure from alignment, spacing and a small type scale; few borders; no decorative effects.
- Regular weight by default (`--weight-regular`, 430). `--weight-medium` (500) for view titles, section and group labels, dialog titles and card titles; `--weight-strong` (600) only for Markdown headings, a dialog's question and the title being renamed. Markdown bold keeps the browser's bold (700).
- Type and icons follow the Codex Mac app (decided 2026-11-29, measured below): its type scale and weight, and icons with the same ink size and line weight.
- One accent per theme, the theme's own (decided 2026-11-30): links, focus, buttons, selected and highlighted items, and Puck. Puck's view is a clearly visible shade of it (`--puck-bg`, decided 2026-11-30: darker than the page in light mode, at least 1.12:1 from it); its user messages, chips, table heads, code blocks and selected rows take the page color (`--bg-raised`) so they stand out on that shade, and attached files and code inside its messages take the shade; no purple of its own.
- A person's messages are tinted with the theme's accent, as in Amp (decided 2026-11-30): `--bg-user` plus a soft glow of `--accent` (8%) at the top left, like Amp's `alchemy-glow` bubble (O, Amp's CSS: a base color per theme and a radial gradient of its accent). Text selection is `--accent` at 24%; only `--fg` is checked on it (muted text and links under a selection can fall to about 3:1, as under the system highlight before).
- Quiet steps between surfaces, as in Codex (decided 2026-11-30): the sidebar and user messages sit only a little apart from the page. See Amp themes, Mapping.
- Topography, as in Codex (decided 2026-12-08): lighter surfaces sit forward. The rail's ground (`--bg-side`) sits behind the content card (`--bg`), which is set apart only by its lighter color, with no border; the Work drawer, menus and dialogs (`--bg-raised`) sit on or above the card. In Cue's themes (`ui/lib/cue-themes.ts`, `cueGround`) the card keeps each theme's page color and the ground recedes one step of 1.05:1 behind it (Codex: `#f4f4f2` behind `#f9f9f7`, 1.045:1, O from a screenshot), toward the ink in light mode and toward black in dark mode, so no content color or its contrast changes. The rail's current item, and a hovered one, step forward to the card's color. The card and the drawer keep a 12px radius (`--radius-shell`) in every theme, also in the square themes (Swiss, Editorial, Terminal, Agenda), whose controls stay square. `pnpm check:cue-theme` fails when the step leaves 1.04 to 1.12:1, when a raised surface is not at least 1.04:1 lighter than the card (only a white page, Swiss light, may be level, where the drawer's line and shadow set it apart), or when text fails 4.5:1 on the ground. Swiss dark's panel is `#141414` (was the page's `#0a0a0a`), so its drawer sits forward.

## Theming (decided)

- Every color is a token on `:root`, written with `light-dark(light, dark)`, so each theme follows the system's appearance with one line per token. `color-scheme: light dark` turns it on.
- The themes are Amp's own (decided 2026-11-29): Daydream (`theme-0`, Amp's default) on `:root`, and Deadpan, Reibey Red, Remarkable Dusk, Downtown, Glass-Steagall Blue and Lights Out under `:root[data-theme='theme-N']`, Amp's IDs. `data-theme` on `<html>` picks one. See Amp themes below.
- **Which theme shows:** the theme chosen in Amp (`color_theme`), unless Settings > Theme sets one for this Mac. That choice is the client's own setting, kept in `~/.cue/state/settings.json` on the Mac (`theme`, null follows Amp), so each Mac can differ. The client reads Amp's choice when it starts and when the window comes back; the server asks Amp each time, without a cache, so a change made in Amp shows on the next return (O, 2026-11-30: a real change in Amp showed 3 s after a real focus of the Mac app; with the old 60 s cache it did not). When Amp cannot be reached, the theme already shown stays. `index.html` applies the last theme shown (`localStorage` `amc-theme:<base path>`, so a preview does not overwrite the live app's) before the first paint, so the page does not flash Daydream.
- Components use tokens only, never raw colors (decided 2026-11-30, checked by `pnpm check:theme`): no hex, color function or named color in `ui/` or the Mac shell outside the theme blocks in `app.css`. One exception, by exact text: the shell's "Starting Cue" note (`AppDelegate.swift`, `color:#888`), which shows before the client's CSS exists. The check covers CSS (also across lines), Svelte `style:` and `style=`, SVG color attributes, colors set from code, data URIs and Swift's native colors. Colors in the theme blocks are written only as hex, `rgb()` and `light-dark()` (`var()` and `calc()` may combine them), so the contrast check reads every token right. `shell/mac/make-icon.swift` (the app icon) is outside the scan. The select chevron is drawn with `--muted` gradients, the danger hover is the `--danger-fill-hover` token, and the Shaper picker's overlay uses `--accent` and `--accent-soft`.

## Tokens

| Group | Tokens | Use |
| --- | --- | --- |
| Surfaces | `--bg`, `--bg-side`, `--bg-raised`, `--bg-subtle`, `--bg-user`, `--hover`, `--selected`, `--code-bg` | Page, sidebar, menus and dialogs and composers, chips, user messages, row states, code |
| Text | `--fg`, `--muted`, `--faint` | Body; secondary (meta, labels); tertiary (times, placeholders, empty states) |
| Lines | `--rule`, `--rule-strong`, `--diamond` | Dividers (light, as in Codex); control borders; the Space marker |
| Roles | `--attention` (new-work dots: Amp themes use the accent; each Cue theme sets its own color, at least 3:1 on its surfaces, `pnpm check:cue-theme`), `--accent`, `--accent-soft`, `--accent-fill`, `--accent-fill-hover`, `--on-accent`, `--danger`, `--danger-soft`, `--danger-fill`, `--danger-fill-hover`, `--on-fill`, `--puck-bg`, `--link-line` | Links, focus, unread, Puck's label, a focused composer's border; the primary button (`--accent-fill` with `--on-accent`); destructive and errors; light text on colored fills (danger, the unchecked switch knob); Puck's tint; links underlined where the accent is the text color (Deadpan, Lights Out) |
| Elevation | `--shadow-color`, `--shadow-pop`, `--shadow-knob`, `--backdrop` | Menus, dialogs and toasts; switch knob; dialog scrim |

`light-dark()` takes colors only, so a shadow token takes its color from `--shadow-color` rather than wrapping the whole shadow.

**Contrast (checked, O 2026-11-30, in all seven themes, light and dark; 1106 pairs, lowest 4.51:1; `pnpm check:theme`, [`scripts/check-theme.mjs`](../scripts/check-theme.mjs)):** `--fg`, `--muted` and `--faint` are at least 4.5:1 on every surface and row state (Puck's tint and selected rows too), `--on-accent` on `--accent-fill` and `--accent-fill-hover`, and `--on-fill` on `--danger-fill` and `--danger-fill-hover`; `--accent` on the main pane, the sidebar (also hovered and Puck's selected row), menus (also hovered), user messages, `--accent-soft` and Puck's view; `--danger` on the main pane, the sidebar, menus (also hovered) and chips (`--bg-subtle`). User messages count with their glow, in chats and in Puck, and `--fg` on selected text. The same check fails when a theme's accent leaves Amp's hue; when `--bg-user` is not tinted with the accent or `--puck-bg` is not a clear shade of it; when the components stop painting these from their tokens; on any hard-coded color outside the theme blocks (above); and on violet (OKLCH hue 275° to 330°, chroma from 0.012, so violet greys such as Puck's old `#1d1a24` count) in any theme block but Remarkable Dusk's.

**Row states (checked, O 2026-11-29; rechecked in every theme on 2026-11-30):** Rows: hovered and selected on `--bg` and `--bg-side`, hovered on `--puck-bg`, and a hovered menu item on `--bg-raised`, in light and dark; Puck's selected rows are `--bg-raised`. Muted or faint text never sits on `--selected` over `--bg-raised`: both labels of New Chat's "where it runs" toggle are `--fg`, and the raised pill with its ring marks the choice (the unselected label was `--muted`, 4.25:1 in dark). A row's time shows in `--faint` on hover and selection. `--faint` sits close to `--muted`; the two differ mostly by use (see Amp themes for how it is set). A tool line's summary goes from faint to `--fg` on hover.

## Amp themes (decided 2026-11-29)

**Source (O, 2026-11-29):** Amp's web app CSS, `app.95a4ef106c5cd075.css` and `app-shell.24d0106aa7302402.css` (the files Amp's settings page loads; names change per deploy). Each theme sets `--background`, `--foreground`, `--muted-foreground`, `--accent` and the rest on `:root[data-amp-theme='theme-N']`; the settings page and the app shell add `--app-shell-background`, `--app-surface-background` and `--app-shell-foreground`. Every value was resolved by Chromium from those files (Amp's CSS in a blank page, `data-amp-theme` set, each `var()` read as sRGB), not picked from screenshots. Daydream matches Amp's live settings page (signed-in test browser, computed styles): shell `#e4eae0`, card `#f9fdf6`, dark shell `#0b0d0b`, card `#0c1516`. Amp's theme names come from `manage_amp` settings (`color_theme`).

**Mapping** (ours ← Amp's, in every theme):

| Ours | Amp's | Why |
| --- | --- | --- |
| `--bg-side` | `--app-shell-background`, 30% of the way from `--bg` (sRGB mix) | The window's tinted ground, lighter than Amp's as in Codex (2026-11-30): Daydream `#f3f7ef` (Amp's `#e4eae0`) |
| `--bg` | `--app-surface-background` | The content card, as Amp's settings cards |
| `--bg-raised` | `--popover` (= the surface) | Menus and dialogs; in Amp they share the card's color, so in dark mode only the shadow and line set a menu apart |
| `--bg-subtle`, `--code-bg` | `--muted` over `--bg`, 55% of the way from `--bg` (sRGB mix) | Opaque, for chips and code; the step matches Codex's (2026-11-30) |
| `--bg-user` | derived | `--bg-subtle`'s OKLab lightness (light −0.006, dark +0.012) with the theme accent's hue at chroma 0.022 (dark 0.03); neutral in Deadpan and Lights Out. Amp's own bubble colors differ per theme; this keeps our steps |
| `--hover` | `--accent` at 60% of its alpha | Amp's `hover:bg-accent/60` |
| `--selected` | `--accent` | Amp's `aria-[current=page]:bg-sidebar-accent` |
| `--fg` | `--app-shell-foreground` | Amp's UI text (softer than `--foreground` in dark) |
| `--muted` | `--muted-foreground` | |
| `--faint` | derived | Amp has no third text color: `--muted` mixed toward `--bg` as far as 4.55:1 on every surface and row state allows |
| `--rule`, `--rule-strong` | `--border`, `--input-border` | Translucent, as in Amp |
| `--diamond` | derived | `--muted` 45% over `--bg` |
| `--accent`, `--accent-soft` | `--theme-accent`, then that at 10% / 12% | The theme's own accent (Daydream green `#4f8457` / `#97cc9a`; Deadpan and Lights Out: the text color). Moved toward black (light) or white (dark) only as far as AA needs |
| `--accent-fill`, `--accent-fill-hover`, `--on-accent` | `--theme-accent`, derived, the theme's ink | The primary button and the checked switch's track take the theme's accent, with the mode's own ink (Downtown light takes the dark ink on its yellow); the fill moves away from the ink only as far as AA needs, and hover 12% further (OKLab mix). Downtown light's yellow button and switch track are 1.65:1 against the page, as Amp's own button is; their text and the knob pass. Deadpan and Lights Out keep Amp's `--primary`, `--primary-hover`, `--primary-foreground` |
| `--danger`, `--danger-fill`, `--on-fill` | `--destructive`, `--destructive-background`, `--destructive-foreground` | |
| `--danger-fill-hover` | derived | `--danger-fill` 15% toward black (OKLab), Amp's destructive hover |
| `--puck-bg` | derived | `--bg`'s OKLab lightness moved (darker in light mode, lighter in dark) until it is 1.12:1 from `--bg`, with the theme accent's hue at chroma 0.03 (dark 0.025); a neutral shade in Deadpan and Lights Out |
| Shadows, `--backdrop` | none | One value on `:root` |

**Changed for AA (light mode only, besides the accent):** Amp's own light values fall short on our surfaces, so these move toward black only as far as 4.55:1 needs, keeping the hue: `--danger` 0.11 to 0.14 (Amp `#c44f4a`: 3.76:1 on Daydream's shell) and `--danger-fill` 0.03 (`#fafafa` on `#c44f4a` was 4.41:1). Every other token equals Amp's value or follows the derivation above.

**To refresh** when Amp changes its palette: resolve the same Amp variables again from the current CSS files, apply the mapping above, update the accents in `scripts/check-theme.mjs`, and run `pnpm check:theme` (open: the extraction script is not in the repo).

## Type scale

One family, the system font: `--font` is `-apple-system, BlinkMacSystemFont, 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif`, so SF Pro in WebKit (the Swift shell) and Chromium on macOS, and Segoe UI Variable in WebView2 on Windows (I, not tested). `--mono` (`ui-monospace, 'SF Mono', Menlo, 'Cascadia Mono', Consolas, monospace`) for code. Base 14px at weight 430, line height 1.5 (1.6 in the transcript), letter spacing normal, `-webkit-font-smoothing: antialiased`. Components set sizes and weights only through these tokens; no raw `font-size` or `font-weight` values.

| Token | Size | Use |
| --- | --- | --- |
| `--text-xs` | 12px | Times and counts in rows, badges, small panel text |
| `--text-s` | 13px | Secondary content in a view (tool lines, thinking, model picker, descriptions, tables), code blocks and inline code, meta, notices |
| `--text-m` | 14px | Body, navigation, controls, view titles, section and group labels |
| `--text-l` | 16px | Dialog titles |
| `--text-xl` | 22px | Reserved for display text; not used yet |

| Token | Weight | Use |
| --- | --- | --- |
| `--weight-regular` | 430 | All text by default (set on `body`) |
| `--weight-medium` | 500 | Titles and labels, as in Direction |
| `--weight-strong` | 600 | Markdown headings, a dialog's question, a title being renamed |

430 renders as a true intermediate weight with variable system fonts: SF Pro in WebKit and Chromium (O, 2026-11-29: "business opportunities" draws 146.5px at 430 and 145px at 400 in both engines) and Segoe UI Variable on Windows (I, not tested). A font without a weight axis rounds it to 400. SF Mono has no weight axis, so code draws at 400.

### Codex Mac reference (O, 2026-11-29)

Read from `/Applications/ChatGPT.app` (bundle `com.openai.codex` 26.1120.50957; Electron, so Chromium): its CSS sets, for the Mac window (`[data-codex-window-type=electron]`), the UI weight to 430, `--text-sm` 13px, `--text-xs` 12px, `--text-base` 14px, code at `--text-sm`, letter spacing 0 and antialiased smoothing, on the system font. Measured on a window capture at 2x: sidebar rows 14px at 430 (ink width of "business opportunities" 146.5px), group labels 14px at 500, rows 31px apart. Its icons are a proprietary OpenAI set (20-unit filled outlines), drawn about 13px tall in a 16px box with a 1.15 to 1.25px line, and 16 to 17.5px in the 20px rail. Not adopted: its 31px row height (layout, not type).

## Space and size

- Spacing on a 4px scale: `--sp-1` 4, `--sp-2` 8, `--sp-3` 12, `--sp-4` 16, `--sp-5` 24, `--sp-6` 32.
- Controls and list rows 28px high (`--control-h`, `--row-h`); view headers 48px (`--header-h`); rail 48px (`--rail-w`); sidebar 312px (`--sidebar-w`, 264px before the rail); reading column 760px (`--content-w`).
- Every view has a 48px header whose title aligns with the centered reading column: `padding: 0 max(var(--sp-5), calc((100% - var(--content-w)) / 2))`.
- Radius: 6px controls and rows, 8px menus and code, 12px composers, cards and dialogs.

## Components

- **Buttons:** secondary by default; `.primary` (the theme's accent: `--accent-fill` with `--on-accent`, `--accent-fill-hover` on hover, also in Puck), `.danger` (`--danger-fill` with `--on-fill`, `--danger-fill-hover` on hover), `.ghost` (text only), `.icon` (28px square), `.link`. A disabled primary is an outline with faint text.
- **Fields:** inputs, selects and textareas share one border, radius and focus ring (accent border plus a 3px soft ring). Selects draw their own chevron.
- **Row** (`.row` with `.label` and `.meta`): every list in the sidebar, a Space's threads and Puck's past conversations. Right slot: a spinner when working, a dot when unread, else the time, shown only on hover or selection.
- **Section label** (`.section-label`): 14px muted, weight 500.
- **Composer** (`Composer.svelte`): one bordered box, voice first, on Home, in chats, Spaces, Puck and New Chat (decided 2026-12-08): files, the text field, then a toolbar with + (attach, or a menu of the caller's actions), the model menu, the caller's extras, the mic, and one main button that is Talk while the draft is empty and the send label (Send, Post, Queue, Steer) once it has text. A live call puts Mute and End beside it. Enter follows Amp's `enter_key_behavior`. Effort shows once a model is set.
- **Dialogs and errors:** `confirmAction()` and `showError()` in `ui/lib/dialog.svelte.ts` replace the browser's `confirm` and `alert`, except in the parked Shaper editor, whose discard still uses `confirm`. A destructive dialog focuses Cancel. Load errors show inline as a `.notice` (danger text, no fill) with Retry.
- **Sidebar groups:** a 14px muted label at weight 500 with 20px above it, on the icon column; the chevron and the group's add action show on hover. Group actions sit on the same right edge as row actions.
- **Sidebar rows:** rows with an icon, and rows inside a project, have a 16px lead slot (folder, the Space diamond, or empty) then the label, so those labels start on one column (8px padding + 16px + 8px gap = 32px). Chat rows and "None" at the top level of a group sit flush with the group label (16px). An open project's list has `--sp-2` below it and slides open in 160 ms. Hover actions (••• , New chat, a group's plus) are 14px icons in 22px buttons.
- **Space diamond** (`.diamond`): 6px, `--diamond`, wherever a Space is marked: sidebar, a Space's list header and rows, hover cards, Archived Chats.
- **Schedule marks** (`Schedules.svelte`, `SchedulesView.svelte`): a 12px `scheduled` icon after a row's title (`--muted`, `--faint` when paused or ended); in a header, a 24px toggle (icon and `--text-s` text, no border, `--selected` while pressed). Pressed, the content area lists the schedules in the content column: rows of name, runs and next (`--text-s`, `--muted`), thin `--rule` lines between them, paused and ended rows `--faint`; a row opens in place to its details and actions.
- **Hover card** (`HoverCard.svelte`): beside a sidebar row after 450 ms; a title with the time, then icon lines for where the item lives. Replaces native tooltips in the sidebar.
- **Shell:** the rail's ground (`--bg-side`) fills the window; the content area is a card (`--bg`, no border, `--radius-shell`, 8px margin) on Home, Boxes and Settings alike. The rail (48px, `--rail-w`) holds Home, Boxes and Settings: 32px icon buttons with 20px icons, `--bg` on the current item (the card's color) and a tooltip on hover and focus (`--bg-raised`, `--text-s`, the menu shadow). There is no docked sidebar. **Work drawer** (decided 2026-12-08): Home's Work button or ⌘B shows the Work list as a card beside the rail, 8px from the window's top and bottom (312px, `--bg-raised`, a `--rule` line, `--radius-shell`, `--shadow-pop`). It slides and fades in from the left over 200 ms and out over 150 ms, with a 48px header ("Work" and a close button). It closes on a pick, Escape, a click outside or Tab past its end. Focus moves to the card itself, so no row shows a ring until Tab; after a pointer open, Escape drops focus rather than returning it to the Work button. Groups and projects slide open and shut in 160 ms. A row's right edge holds, in order, the working spinner, the new-work dot (8px, `--attention`) or the time on hover, then the schedule clock.
- **Modal** (`Modal.svelte`): title, close button, Escape and backdrop click cancel. Used for New Project and Add Folder.
- **What's in Play** (decided 2026-12-08): as in the prototype's `#over`, the sheet covers Cue's whole content area from its top edge, with no gap, frame or scrim of its own; the rail stays beside it. Its list scrolls only above the deck, so no row sits under the What's in Play button or the composer, and its content keeps the prototype's 1240px measure. Projects are columns while each gets at least 130px (about the prototype's six in 900px). With less room, each band (Needs You, In Progress and the rest) wraps its projects in named groups, as many to a row as fit and one at a time on a phone, so nothing runs off the side. Close and Escape close it.
- **Chip:** a quiet toolbar button with an icon, a short value and a down chevron, such as the folder on My Mac.
- **Icons:** Lucide line icons (lucide.dev, ISC license), one path each in `Icon.svelte`, `currentColor`. The viewBox (`-1.5 -1.5 27 27`) adds 1.5 units around Lucide's 24-unit grid, so a 16px icon holds about 13px of ink, as Codex's do (O 2026-11-29: 12 to 13px for box-shaped icons; Codex's measure 12 to 13px). The line is `--icon-stroke` (1.15px, as Codex's row icons; its folders draw 1.0px and its rail 1.25px) in screen pixels at every size (`vector-effect: non-scaling-stroke`, in `app.css`), close to the stem of regular text, so 12px icons no longer draw thinner lines (O 2026-11-29: the same line at 12 to 20px in WebKit and Chromium, also when rotated or inserted as HTML). The stroke weight stays as it is (decided 2026-11-29). Sizes: 16px beside body text, 14px in small buttons, 12px for chevrons in 13px text, 20px in the rail and in Add Project's choices, 13px in Markdown chips, 10px for the New Chat folder chip's chevron. To add an icon, convert Lucide's SVG to one path and add it to `Icon.svelte` rather than a text glyph. Markdown chips use the same viewBox (`ui/lib/markdown.ts`).

## Startup and recovery states (decided 2026-12-08)

- **One look for waiting:** opening, reconnecting and signing in again share `.boot` in `app.css`: one centered column on the page color, a title at `--text-xl`, one muted line, one primary action. While Cue works it shows `.pulse`, the Talk button's waveform animated (held still under reduced motion). The opening mark fades in after 0.35 s, so a fast start never flashes it.
- **Plain words:** these states name Cue, Amp and the person's account, never Puck, the helper or keys. The Mac app's own waiting note says "Starting Cue…".
- **Catch-up says what it covered (README, No false all-clears):** Home shows one status line under Talk: "Catching up on your work…" while a check is slow, "Checked your work at 2:14 PM" after it, or "Couldn't check for new work at 2:14 PM. Trying again in a few minutes. Try Now" until a later check succeeds. "Nothing needs you right now" shows only after a successful check; after a failure it reads "Nothing saved needs you". A new account whose check finds no work gets the zero state, "You're all set".
- **Signed out:** when this computer is not signed in to Amp as Cue starts (a first run, or `amp logout` and then a restart of Cue), the helper answers `AMP_SIGNED_OUT` and the page shows "Sign in to Amp" with `amp login`. It checks every 3 s and continues by itself.
- **Developer preview:** the sample-data preview shows "Developer Preview · Sample Data" in the top right of every screen. Real installs never load it.
- **Reconnecting:** the page reloads by itself when the account comes back. A second drop within a minute shows "Connected again" with Reload instead of reloading in a loop.
- **Demo States (developer only, decided 2026-12-08):** a "Demo States" button in the top right shows every state above by area (Startup and Sign-In, Home and Catch-Up, Connection, Work Drawer, Schedules, Amount of Data). Picking one reloads the tab into it, labeled "Demo State · <name> · Sample Data" with Change and Exit. A state answers some calls in the page (`ui/lib/demo-states.ts`); other reads go to the real helper, writes are refused, and drafts, coordinator recovery and the last-visit time are never written, so it sends nothing and changes no saved work (a theme picked in a demo still sticks). It shows in the developer preview, and in a real Cue only with `"developer": true` in the helper's `settings.json` (Mac: `~/.cue/state/settings.json`; the orb Cue: `~/.local/state/cue/app/state/settings.json`), read on each page load. Other areas add states to `DEMO_STATES`.
- **To see them:** the fake-data preview takes `?scenario=` on the page: `first`, `slow`, `failed`, `signin`, `signedout` and `lost` (`server/preview.ts`).
