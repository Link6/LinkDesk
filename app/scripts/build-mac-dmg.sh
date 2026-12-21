#!/usr/bin/env bash
set -euo pipefail

zip_path=${1:?Usage: build-mac-dmg.sh path/to/macOS-arm64-preview.zip}
scripts=$(cd "$(dirname "$0")" && pwd -P)
cd "$(dirname "$zip_path")"
archive=$(basename "$zip_path")
[[ "$archive" == LinkDesk-*-macOS-arm64-preview.zip ]]
[[ -s "$archive" && -f "$archive.sha256" ]]
[[ "$(shasum -a 256 "$archive")" == "$(cat "$archive.sha256")" ]] || {
  echo "Checksum mismatch for $archive" >&2
  exit 1
}
dmg="${archive%.zip}.dmg"

# Keep temporary files beside the output so the verified image can be renamed into place.
work=$(mktemp -d "$(pwd -P)/.dmg-build.XXXXXX")
mounted=false
cleanup() {
  if [[ "$mounted" == true ]]; then
    hdiutil detach "$work/mount" || return
  fi
  rm -rf "$work"
}
trap cleanup EXIT

mkdir "$work/stage" "$work/mount"
ditto -x -k "$archive" "$work/stage"
codesign --verify --deep --strict "$work/stage/LinkDesk.app"
python3 "$scripts/mac-layout.py" build "$work/stage/LinkDesk.app" "$work/$dmg"
hdiutil verify "$work/$dmg"

# Check the mounted image before it becomes a release asset.
hdiutil attach "$work/$dmg" -readonly -nobrowse -mountpoint "$work/mount"
mounted=true
[[ "$(readlink "$work/mount/Applications")" == /Applications ]]
[[ -x "$work/mount/LinkDesk.app/Contents/MacOS/LinkDesk" ]]
python3 "$scripts/mac-layout.py" verify "$work/mount"
mkdir "$work/installed"
ditto "$work/mount/LinkDesk.app" "$work/installed/LinkDesk.app"
hdiutil detach "$work/mount"
mounted=false

# Launch the copy with the image ejected, just as after a drag installation.
differences=$(rsync -rclpin --delete "$work/stage/LinkDesk.app/" "$work/installed/LinkDesk.app/")
if [[ -n "$differences" ]]; then
  printf 'Installed app differs from ZIP:\n%s\n' "$differences" >&2
  exit 1
fi
codesign --verify --deep --strict --verbose=2 "$work/installed/LinkDesk.app"
xcrun swift "$scripts/../test/smoke/mac-launch.swift" "$work/installed/LinkDesk.app" "$work/profile"

(cd "$work" && shasum -a 256 "$dmg" > "$dmg.sha256")
mv "$work/$dmg" "$dmg"
mv "$work/$dmg.sha256" "$dmg.sha256"
cat "$dmg.sha256"
