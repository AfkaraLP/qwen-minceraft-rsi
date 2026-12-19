#!/usr/bin/env bash
# Sets up the rollout server: vanilla 26.1 (the version mineflayer 4.39 supports) under the Fabric loader, with
# ViaFabric so newer clients (e.g. 26.3) can join to watch. Fabric keeps vanilla gameplay, unlike Paper.
# Needs java 25 on PATH (nix shell nixpkgs#jdk25_headless).
set -euo pipefail
cd "$(dirname "$0")/.."
VANILLA_URL=https://piston-data.mojang.com/v1/objects/3872a7f07a1a595e651aef8b058dfc2bb3772f46/server.jar
VANILLA_SHA=3872a7f07a1a595e651aef8b058dfc2bb3772f46
FABRIC_LOADER=0.20.1
FABRIC_INSTALLER=1.1.2
FABRIC_API=https://cdn.modrinth.com/data/P7dR8mSH/versions/1Tj1Vv5F/fabric-api-0.155.4%2B26.1.2.jar
VIAFABRIC=https://cdn.modrinth.com/data/YlKdE5VK/versions/qKZHtXMR/ViaFabric-0.4.22%2B197-26.x.jar

mkdir -p server/26.1
if ! echo "$VANILLA_SHA  server/26.1/server.jar" | sha1sum -c --quiet 2>/dev/null; then
  curl -fL "$VANILLA_URL" -o server/26.1/server.jar
  echo "$VANILLA_SHA  server/26.1/server.jar" | sha1sum -c
fi

F=server/26.1-fabric
mkdir -p "$F/mods"
if [ ! -f "$F/fabric-server-launch.jar" ]; then
  curl -fL "https://maven.fabricmc.net/net/fabricmc/fabric-installer/$FABRIC_INSTALLER/fabric-installer-$FABRIC_INSTALLER.jar" -o "$F/installer.jar"
  (cd "$F" && java -jar installer.jar server -mcversion 26.1 -loader "$FABRIC_LOADER" -dir .)
  rm "$F/installer.jar"
fi
[ -f "$F/mods/fabric-api.jar" ] || curl -fL "$FABRIC_API" -o "$F/mods/fabric-api.jar"
[ -f "$F/mods/viafabric.jar" ] || curl -fL "$VIAFABRIC" -o "$F/mods/viafabric.jar"
ls -la "$F" "$F/mods"
