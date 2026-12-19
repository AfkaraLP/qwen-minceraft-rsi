#!/usr/bin/env bash
# Builds mod/ (mcenv-determinism) into server/26.1-fabric/mods/. 26.1 is unobfuscated, so plain javac against the
# game jar works: no Gradle, no remapping. Needs java 25 + unzip on PATH.
set -euo pipefail
cd "$(dirname "$0")/.."
B=mod/build
rm -rf "$B" && mkdir -p "$B/cp" "$B/classes"
# Game jar and its libraries come out of the vanilla bundler jar.
(cd "$B/cp" && unzip -q -o ../../../server/26.1/server.jar 'META-INF/versions/*' 'META-INF/libraries/*')
CP=$(find -L "$B/cp" server/26.1-fabric/libraries -name '*.jar' | tr '\n' ':')
javac -nowarn -proc:none --release 21 -cp "$CP" -d "$B/classes" $(find mod/src -name '*.java')
cp mod/resources/* "$B/classes/"
(cd "$B/classes" && jar --create --file ../mcenv-determinism.jar .)
cp "$B/mcenv-determinism.jar" server/26.1-fabric/mods/
echo "built server/26.1-fabric/mods/mcenv-determinism.jar"
