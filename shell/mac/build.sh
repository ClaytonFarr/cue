#!/bin/sh
# Builds the Mac shell with SwiftPM (Command Line Tools are enough) and installs it to ~/Applications.
#   pnpm shell:mac            build and install "Cue.app"
#   pnpm shell:mac --no-install   build into shell/mac/.build only
#   sh shell/mac/build.sh --print-dest   print where the app installs, and stop
# With CUE_INSTANCE (another copy on this Mac, such as a test install): its own app name, bundle ID, job
# labels, home and page (CUE_LIVE_PORT). It installs to ~/Applications as "Cue <instance>.app", where Spotlight finds
# it, or to <home>/Applications when CUE_HOME names another home (scripts/test-mac-install.sh).
# The app is signed ad hoc for this Mac only (local, unsigned build).
set -eu
# Settings are CUE_*, such as CUE_INSTANCE; the older AMC_* names still work, and a CUE_ name wins (server/env.ts).
for V in $(env | sed -n 's/^AMC_\([A-Z0-9_]*\)=.*/\1/p'); do eval "if [ -z \"\${CUE_$V+x}\" ]; then export CUE_$V=\"\$AMC_$V\"; fi"; done
cd "$(dirname "$0")"
NO_INSTALL=""; PRINT_DEST=""
for A in "$@"; do case "$A" in --no-install) NO_INSTALL=1 ;; --print-dest) PRINT_DEST=1 ;; *) echo "unknown option $A" >&2; exit 64 ;; esac; done
NAME="Cue"
# Bundle ID com.cue.app since 2026-12-09 (before: com.amp-malleable-client.app). macOS keeps the app's web data
# (drafts, theme, Home's state), its window place and its mic and notification permissions by bundle ID. The install
# below carries the data over once; the permissions can't be carried, so macOS asks for them again.
ID="com.cue.app"; OLD_ID="com.amp-malleable-client.app"
APPS="$HOME/Applications"
APP_ENV=""
INSTANCE="${CUE_INSTANCE:-}"
if [ -n "$INSTANCE" ]; then
  case "$INSTANCE" in *[!a-z0-9-]*) echo "CUE_INSTANCE: lowercase letters, digits and dashes only" >&2; exit 64 ;; esac
  AHOME="${CUE_HOME:-$HOME/.cue-$INSTANCE}"
  NAME="Cue $INSTANCE"; ID="$ID.$INSTANCE"; OLD_ID="$OLD_ID.$INSTANCE"
  [ -z "${CUE_HOME:-}" ] || APPS="$AHOME/Applications"
  APP_ENV="<key>LSEnvironment</key><dict><key>CUE_INSTANCE</key><string>$INSTANCE</string><key>CUE_HOME</key><string>$AHOME</string><key>CUE_SHELL_URL</key><string>http://127.0.0.1:${CUE_LIVE_PORT:?CUE_LIVE_PORT is required with CUE_INSTANCE}/</string></dict>"
fi
if [ -n "$NO_INSTALL" ]; then DEST=".build/$NAME.app"; else DEST="${CUE_SHELL_INSTALL_DIR:-$APPS}/$NAME.app"; fi
if [ -n "$PRINT_DEST" ]; then echo "$DEST"; exit 0; fi
STAGE=".build/stage/$NAME.app"
OUT="$STAGE"
C="$OUT/Contents"

swift build -c release --product Cue
rm -rf "$OUT"
mkdir -p "$C/MacOS" "$C/Resources"
cp .build/release/Cue "$C/MacOS/Cue"
cp ../../.agents/skills/reporting-cue-decisions/SKILL.md "$C/Resources/WorkerSkill.md"

cat > "$C/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>$ID</string>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleDisplayName</key><string>$NAME</string>
  <key>CFBundleExecutable</key><string>Cue</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1</string>
  <key>CFBundleVersion</key><string>$(git rev-list --count HEAD 2>/dev/null || echo 1)</string>
  <key>LSMinimumSystemVersion</key><string>26.2</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Cue uses the microphone when you call Puck.</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>$APP_ENV
</dict></plist>
EOF

ICONSET=".build/AppIcon.iconset"
rm -rf "$ICONSET" && mkdir -p "$ICONSET"
swift make-icon.swift ".build/icon-1024.png"
for S in 16 32 128 256 512; do
  sips -z $S $S .build/icon-1024.png --out "$ICONSET/icon_${S}x${S}.png" >/dev/null
  D=$((S * 2)); sips -z $D $D .build/icon-1024.png --out "$ICONSET/icon_${S}x${S}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$C/Resources/AppIcon.icns"

codesign --force --sign - "$OUT"
plutil -lint "$C/Info.plist" >/dev/null

# An app built before 2026-11-30 made the helper's jobs its login items (SMAppService with amc-job). Its own
# --unregister turns them off and runs the jobs from their job files, where this app finds them; it needs the old
# app's bundle, so it runs before the new one replaces it. Only for the installed app, never a build-only run.
if [ -z "$NO_INSTALL" ] && [ -d "$DEST/Contents/Library/LaunchAgents" ]; then
  echo "turning off the old app's login items"
  "$DEST/Contents/MacOS/Cue" --unregister || echo "a job did not start from its job file; the new app starts the helper when it opens" >&2
fi
# The rename's one-time carry-over (2026-12-09): the old ID's web data and preferences become the new ID's, only while
# the app is closed (its storage could be mid-write) and only when the new ID has none yet. The old folders stay.
if [ -z "$NO_INSTALL" ]; then
  if pgrep -fx "$DEST/Contents/MacOS/Cue" >/dev/null; then
    # Installing now would start the new ID with empty storage, and the copy would never run.
    if [ ! -d "$HOME/Library/WebKit/$ID" ] && [ -d "$HOME/Library/WebKit/$OLD_ID" ]; then
      echo "Cue is open: quit it and run this again, so its drafts and theme move to the new bundle ID" >&2; exit 1
    fi
  else
    for D in WebKit HTTPStorages; do
      if [ -d "$HOME/Library/$D/$OLD_ID" ] && [ ! -e "$HOME/Library/$D/$ID" ]; then
        ditto "$HOME/Library/$D/$OLD_ID" "$HOME/Library/$D/$ID" && echo "carried over $D data from $OLD_ID"
      fi
    done
    if defaults read "$OLD_ID" >/dev/null 2>&1 && ! defaults read "$ID" >/dev/null 2>&1; then
      defaults export "$OLD_ID" - | defaults import "$ID" - && echo "carried over preferences from $OLD_ID"
    fi
  fi
fi
# Update the app in place (rsync into the same folder), so its Login Items and permissions entries stay one app.
mkdir -p "$DEST"
rsync -a --delete "$STAGE/" "$DEST/"
codesign --verify --strict "$DEST"
echo "installed: $DEST (quit and reopen the app to use this build)"
