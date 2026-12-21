#!/usr/bin/env bash
set -euo pipefail

zip_path=${1:?Usage: build-mac-dmg.sh path/to/macOS-arm64-preview.zip}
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
ln -s /Applications "$work/stage/Applications"
hdiutil create -srcfolder "$work/stage" -volname LinkDesk -fs HFS+ -format UDZO "$work/$dmg"
hdiutil verify "$work/$dmg"

# Check the mounted image before it becomes a release asset.
hdiutil attach "$work/$dmg" -readonly -nobrowse -mountpoint "$work/mount"
mounted=true
[[ "$(readlink "$work/mount/Applications")" == /Applications ]]
[[ -x "$work/mount/LinkDesk.app/Contents/MacOS/LinkDesk" ]]
# Compare bytes, permissions and symlink targets without following framework links.
for entry in LinkDesk.app extras; do
  differences=$(rsync -rclpin --delete "$work/stage/$entry/" "$work/mount/$entry/")
  if [[ -n "$differences" ]]; then
    printf 'DMG contents differ for %s:\n%s\n' "$entry" "$differences" >&2
    exit 1
  fi
done
cmp "$work/stage/Mac 使用说明.md" "$work/mount/Mac 使用说明.md"
hdiutil detach "$work/mount"
mounted=false

(cd "$work" && shasum -a 256 "$dmg" > "$dmg.sha256")
mv "$work/$dmg" "$dmg"
mv "$work/$dmg.sha256" "$dmg.sha256"
cat "$dmg.sha256"
