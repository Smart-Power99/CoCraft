#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Darwin ]] || { echo "请在 macOS 上构建桌面应用。" >&2; exit 1; }

pnpm run build
repo="$PWD"
arch="$(uname -m)"
node_arch="$arch"
[[ "$arch" != x86_64 ]] || node_arch=x64
mkdir -p release
stage="$(mktemp -d "$repo/release/.macos-XXXXXX")"
trap 'rm -rf "$stage"' EXIT
contents="$stage/CoCraft.app/Contents"
mkdir -p "$contents"/{MacOS,Helpers,Resources/server}
resources="$contents/Resources"
configured_runtime="${COCRAFT_NODE_BINARY-${WE_FAMILY_NODE_BINARY:-}}"
configured_license="${COCRAFT_NODE_LICENSE-${WE_FAMILY_NODE_LICENSE:-}}"
runtime="${configured_runtime:-$(node -p 'process.execPath')}"
license="${configured_license:-$(dirname "$(dirname "$runtime")")/LICENSE}"

# Homebrew links Node to libraries outside the bundle. Use a standalone distribution.
standalone() {
  [[ -x "$1" ]] && ! otool -L "$1" | tail -n +2 | awk '{print $1}' | grep -Ev '^(/usr/lib/|/System/Library/)' | grep -q .
}
if [[ -z "$configured_runtime" ]] && { ! standalone "$runtime" || [[ ! -f "$license" ]]; }; then
  version="v24.22.3"
  base="node-$version-darwin-$node_arch"
  url="https://nodejs.org/dist/$version"
  curl -fLsS --retry 2 "$url/$base.tar.gz" -o "$stage/$base.tar.gz"
  curl -fLsS --retry 2 "$url/SHASUMS256.txt" -o "$stage/checksums"
  (cd "$stage"; awk -v name="$base.tar.gz" '$2 == name { print; found=1 } END { exit !found }' checksums | shasum -a 256 -c -)
  tar -xzf "$stage/$base.tar.gz" -C "$stage" "$base/bin/node" "$base/LICENSE"
  runtime="$stage/$base/bin/node"
  license="$stage/$base/LICENSE"
fi
standalone "$runtime" && [[ -s "$license" ]] || { echo "需要官方独立版 Node.js 24+ 和对应 LICENSE，可指定 COCRAFT_NODE_BINARY / COCRAFT_NODE_LICENSE。" >&2; exit 1; }
"$runtime" -e 'const [major,minor]=process.versions.node.split(".").map(Number); if(process.arch !== process.argv[1] || major<24 || (major===24 && minor<11)) process.exit(1)' "$node_arch"
cp "$runtime" "$contents/Helpers/node"
cp "$license" "$resources/Node-LICENSE"
cp desktop/Info.plist "$contents/Info.plist"
cp server/dist/index.mjs "$resources/server/index.mjs"
cp -R web/dist "$resources/web"
cp -R skills "$resources/skills"
swift_cache="$repo/build/swift-modules"
mkdir -p "$swift_cache"
xcrun swiftc -parse-as-library -swift-version 5 -O -target "$arch-apple-macos14.0" \
  -module-cache-path "$swift_cache" desktop/main.swift -o "$contents/MacOS/CoCraft"
codesign --force --sign - --timestamp=none "$contents/Helpers/node"
codesign --force --sign - --timestamp=none "$stage/CoCraft.app"
codesign --verify --deep --strict "$stage/CoCraft.app"
/usr/bin/ditto -c -k --keepParent "$stage/CoCraft.app" "$stage/CoCraft-macOS-$arch.zip"
if [[ -e "$repo/release/CoCraft.app" ]]; then mv "$repo/release/CoCraft.app" "$stage/previous.app"; fi
mv "$stage/CoCraft.app" "$repo/release/CoCraft.app"
mv "$stage/CoCraft-macOS-$arch.zip" "$repo/release/CoCraft-macOS-$arch.zip"
echo "已构建 $repo/release/CoCraft.app"
