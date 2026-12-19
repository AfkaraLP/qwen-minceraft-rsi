#!/usr/bin/env bash
# Extracts the 26.1 client's block and item textures into assets/26.1/{block,item}/ (renderer, judge, dashboard icons).
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d assets/26.1/block ] && [ -d assets/26.1/item ] && exit 0
tmp=$(mktemp -d)
url=$(curl -fsS https://piston-meta.mojang.com/v1/packages/b7ae1d09015a02142d067e52e22f79d24407315d/26.1.json | grep -o '"client": *{[^}]*}' | grep -o 'https://[^"]*client.jar')
curl -fsSL "$url" -o "$tmp/client.jar"
mkdir -p assets/26.1
for kind in block item; do
  [ -d "assets/26.1/$kind" ] && continue
  unzip -q -o "$tmp/client.jar" "assets/minecraft/textures/$kind/*" -d "$tmp/x"
  mv "$tmp/x/assets/minecraft/textures/$kind" "assets/26.1/$kind"
done
rm -rf "$tmp"
ls assets/26.1/block | wc -l; ls assets/26.1/item | wc -l
