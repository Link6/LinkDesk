#!/usr/bin/env bash
set -euo pipefail

[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
notes="$RUNNER_TEMP/release.md"
awk -v tag="$TAG" '/^## / { if (found) exit; found = ($2 == tag); next } found { print }' app/docs/CHANGELOG.md > "$notes"
grep -q '^- ' "$notes" || { echo "::error::Missing changelog entry for $TAG"; exit 1; }
cat >> "$notes" <<'NOTES'
### 下载与安装

- Windows x64 安装版请选择 `Setup-x64.exe`，便携版请完整解压 `Windows-x64.zip` 后运行 LinkDesk.exe。
- Apple 芯片 Mac 推荐下载 `macOS-arm64-preview.dmg`，打开后将 LinkDesk 拖入「应用程序」。也可下载 `macOS-arm64-preview.zip` 解压安装，两种格式均适用于 macOS 13 或更高版本。
- Windows 未做发布者签名，Mac 预览版使用临时签名，尚未完成 Developer ID 签名和公证，macOS 可能阻止首次打开。每个安装包附带同名的 SHA-256 校验文件。

### SHA-256

| 下载文件 | SHA-256 |
| --- | --- |
NOTES

cd packages
files=()
for suffix in Setup-x64.exe Windows-x64.zip macOS-arm64-preview.dmg macOS-arm64-preview.zip; do
  file="LinkDesk-$TAG-$suffix"
  [[ -s "$file" && -f "$file.sha256" ]]
  hash=$(sha256sum "$file" | cut -d' ' -f1)
  [[ "$(cat "$file.sha256")" == "$hash  $file" ]] || { echo "::error::Checksum mismatch for $file"; exit 1; }
  if [[ "$file" == *.zip ]]; then unzip -tq "$file"; fi
  printf '| `%s` | `%s` |\n' "$file" "$hash" >> "$notes"
  files+=("$file" "$file.sha256")
done

# Only resume a draft created for this commit. Do not replace published assets.
repo="repos/$GH_REPO"
refs=$(gh api "$repo/git/matching-refs/tags/$TAG")
if jq -e --arg ref "refs/tags/$TAG" 'any(.[]; .ref == $ref)' <<< "$refs" >/dev/null; then
  [[ "$(gh api "$repo/commits/$TAG" --jq .sha)" == "$GITHUB_SHA" ]]
fi
if existing=$(gh release view "$TAG" --json isDraft,targetCommitish); then
  jq -e --arg sha "$GITHUB_SHA" '.isDraft and .targetCommitish == $sha' <<< "$existing" >/dev/null ||
    { echo "::error::Release already published or belongs to another commit"; exit 1; }
else
  gh release create "$TAG" --draft --target "$GITHUB_SHA" --title "LinkDesk $TAG" --notes-file "$notes"
fi
gh release upload "$TAG" "${files[@]}" --clobber

# Compare the bytes returned by GitHub before making the draft visible.
verify_dir=$(mktemp -d)
gh release download "$TAG" --dir "$verify_dir"
[[ $(find "$verify_dir" -type f | wc -l) -eq ${#files[@]} ]]
for file in "${files[@]}"; do cmp "$file" "$verify_dir/$file"; done
gh release edit "$TAG" --draft=false --latest
gh api "$repo/releases/tags/$TAG" --jq '{html_url, draft, assets: [.assets[].name]}'
[[ "$(gh api "$repo/commits/$TAG" --jq .sha)" == "$GITHUB_SHA" ]]
printf '[LinkDesk %s](%s/%s/releases/tag/%s)\n' "$TAG" "$GITHUB_SERVER_URL" "$GH_REPO" "$TAG" >> "$GITHUB_STEP_SUMMARY"
