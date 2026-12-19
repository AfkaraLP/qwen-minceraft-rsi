// Downloaded maps as start worlds: a world save (zip) from a URL, cached under maps/, checked for version, copied in.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, cpSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import AdmZip from "adm-zip";
import nbt from "prismarine-nbt";

export const WORLD_VERSION_26_1 = 4786; // version.json world_version of the 26.1 server
const UA = "minecraft-env/0.1 (map download for an RL environment)";

/** Directory of the cached, extracted world (the folder containing level.dat). */
export async function fetchMap(url: string): Promise<{ dir: string; dataVersion: number | null; name: string }> {
  const key = createHash("sha1").update(url).digest("hex").slice(0, 16);
  const root = `maps/${key}`;
  if (!existsSync(`${root}/.done`)) {
    mkdirSync(root, { recursive: true });
    const r = await fetch(url, { headers: { "user-agent": UA }, redirect: "follow", signal: AbortSignal.timeout(300_000) });
    if (!r.ok) throw new Error(`map download failed: HTTP ${r.status} for ${url}`);
    if (/text\/html/.test(r.headers.get("content-type") ?? "")) throw new Error(`${url} is a web page, not a map file: find the direct .zip download link`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 800e6) throw new Error("map is larger than 800 MB");
    new AdmZip(buf).extractAllTo(`${root}/x`, true);
    writeFileSync(`${root}/.done`, url);
  }
  // The world is the shallowest folder with a level.dat.
  const find = (d: string, depth = 0): string | null => {
    if (existsSync(`${d}/level.dat`)) return d;
    if (depth > 4) return null;
    for (const f of readdirSync(d)) { const p = `${d}/${f}`; if (statSync(p).isDirectory()) { const r = find(p, depth + 1); if (r) return r; } }
    return null;
  };
  const dir = find(`${root}/x`);
  if (!dir) throw new Error("no level.dat in the download: not a Java Edition world save");
  let dataVersion: number | null = null, name = "";
  try {
    const parsed = (await nbt.parse(gunzipSync(readFileSync(`${dir}/level.dat`)))).parsed as any;
    dataVersion = parsed.value.Data?.value?.DataVersion?.value ?? null;
    name = parsed.value.Data?.value?.LevelName?.value ?? "";
  } catch {}
  if (dataVersion && dataVersion > WORLD_VERSION_26_1) throw new Error(`map is from a newer version (data version ${dataVersion} > 26.1's ${WORLD_VERSION_26_1}); worlds can't be downgraded`);
  return { dir, dataVersion, name };
}

/** Copy the map into a server directory as its world (the server upgrades older versions on load). */
export function installMap(mapDir: string, serverDir: string) {
  mkdirSync(serverDir, { recursive: true });
  cpSync(mapDir, `${serverDir}/world`, { recursive: true });
}
