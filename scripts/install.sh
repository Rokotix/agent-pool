#!/bin/sh
# Installs (or updates) the Agent Pool desktop app on macOS from the latest GitHub release.
#
#   curl -fsSL https://github.com/Rokotix/agent-pool/releases/latest/download/install.sh | sh
#
# A copy downloaded with curl is not marked as coming from the internet, so macOS opens it without
# the "could not verify" prompt that a .dmg downloaded in a browser gets. The app then updates itself.
set -eu

REPO="Rokotix/agent-pool"
FEED="https://github.com/$REPO/releases/latest/download"
APP="Agent Pool.app"
BUNDLE_ID="com.agentpool.desktop"

say() { printf '%s\n' "$*"; }
fail() { printf 'Agent Pool install: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || fail "this script is for macOS. For Windows and Linux, download the installer from https://github.com/$REPO/releases/latest"

case "$(uname -m)" in
  arm64) arch=arm64 ;;
  x86_64) arch=x64 ;;
  *) fail "unsupported processor: $(uname -m)" ;;
esac

work=$(mktemp -d "${TMPDIR:-/tmp}/agent-pool-install.XXXXXX")
trap 'rm -rf "$work"' EXIT

# latest-mac.yml lists every file of the release with its sha512.
curl -fsSL "$FEED/latest-mac.yml" -o "$work/latest.yml" || fail "could not reach $FEED"
version=$(sed -n 's/^version: *//p' "$work/latest.yml" | head -1)
zip=$(grep -E "^ *- url: .*-mac-$arch\.zip$" "$work/latest.yml" | head -1 | sed 's/^ *- url: *//')
[ -n "$zip" ] || fail "the latest release has no macOS $arch build"
sha=$(awk -v z="$zip" '$0 ~ "url: "z"$" {getline; sub(/^ *sha512: */, ""); print; exit}' "$work/latest.yml")

say "Downloading Agent Pool $version ($arch)…"
curl -fL --progress-bar "$FEED/$zip" -o "$work/app.zip" || fail "download failed"
if [ -n "$sha" ]; then
  got=$(openssl dgst -sha512 -binary "$work/app.zip" | base64 | tr -d '\n')
  [ "$got" = "$sha" ] || fail "the download is damaged (checksum mismatch); run the command again"
fi

ditto -x -k "$work/app.zip" "$work/unpacked"
[ -d "$work/unpacked/$APP" ] || fail "the download has no $APP inside"
xattr -dr com.apple.quarantine "$work/unpacked/$APP" 2>/dev/null || true

# /Applications when it can be written to, else ~/Applications. AP_INSTALL_DIR picks another folder.
dest=${AP_INSTALL_DIR:-/Applications}
if [ ! -w "$dest" ]; then dest="$HOME/Applications"; mkdir -p "$dest"; fi

# Quit a running copy first; quitting also stops a proxy it started.
if [ -z "${AP_INSTALL_DIR:-}" ] && pgrep -f "$APP/Contents/MacOS/" >/dev/null 2>&1; then
  say "Quitting the running Agent Pool…"
  osascript -e "tell application id \"$BUNDLE_ID\" to quit" >/dev/null 2>&1 || true
  i=0; while pgrep -f "$APP/Contents/MacOS/" >/dev/null 2>&1 && [ $i -lt 50 ]; do sleep 0.2; i=$((i+1)); done
fi

rm -rf "$dest/$APP"
mv "$work/unpacked/$APP" "$dest/$APP"
say "Installed Agent Pool $version in $dest."
[ -n "${AP_NO_OPEN:-}" ] || open "$dest/$APP"
