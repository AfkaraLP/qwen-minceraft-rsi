// Play an env yourself: a fresh server with the env's world and setup; whoever joins gets the env's player start and
// plays it with the world running. "!grade" in chat (or leaving) grades the run with the env's terms; it is saved
// next to the agent's rollouts. The server stops 2 minutes after the last player leaves.
// Usage: node src/play.ts <env.json>
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import mineflayer from "mineflayer";
import { startServer, evictLingering, type Server } from "./server.ts";
import { MC_VERSION } from "./task.ts";
import { validateEnv, type EnvSpec, type GradeTerm, type V3, type Box } from "./env/spec.ts";
import { applySetup, applyPlayerStart, countEntities, loadSchematic, type Origin } from "./env/runtime.ts";
import { fetchMap } from "./env/maps.ts";

const spec: EnvSpec = JSON.parse(readFileSync(process.argv[2], "utf8"));
const problems = validateEnv(spec);
if (problems.length) throw new Error(`invalid env: ${problems.join("; ")}`);
const rngSeed = spec.world.rngSeed ?? [...spec.id].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0, 0x811c9dc5);

async function freePort(from: number) {
  const free = (p: number, host: string) => new Promise<boolean>((ok) => { const s = createServer().once("error", () => ok(false)).once("listening", () => s.close(() => ok(true))); s.listen(p, host); });
  for (let p = from; p < from + 200; p++) if (await free(p, "0.0.0.0") && await free(p + 1000, "127.0.0.1")) return p;
  throw new Error("no free port");
}

const runId = `${spec.id}-play${Date.now()}`, dir = `runs/${runId}`;
mkdirSync(dir, { recursive: true });
await evictLingering();
const port = await freePort(25565);
const worldFrom = spec.world.map ? (await fetchMap(spec.world.map.url)).dir : undefined;

let origin: Origin, server: Server;
const players = new Set<string>();
const visited = new Map<string, { x: number; y: number; z: number }[]>();
let answer: string | null = null, sampler: NodeJS.Timeout | undefined, stopTimer: NodeJS.Timeout | undefined, ready = false;
const pending: string[] = [];

async function welcome(name: string) {
  players.add(name);
  clearTimeout(stopTimer);
  await applyPlayerStart(spec, server, origin, name);
  await server.rcon.cmd(`title ${name} times 10 100 20`);
  await server.rcon.cmd(`title ${name} subtitle ${JSON.stringify({ text: spec.goal, color: "yellow" })}`);
  await server.rcon.cmd(`title ${name} title ${JSON.stringify({ text: "Your Task", color: "gold" })}`);
  await server.rcon.cmd(`tellraw ${name} ${JSON.stringify({ text: `Task: ${spec.goal}\nSay !grade to grade your run${spec.agent.tools.includes("answer") ? ", !answer <text> to answer" : ""}.`, color: "yellow" })}`);
  await server.rcon.cmd("tick unfreeze");
  console.log(`[play] ${name} joined: player start applied, world running`);
}

/** Grade from the server's point of view (a human has no agent perception). */
async function gradeTerm(t: GradeTerm, i: number, name: string, start: Record<string, number>): Promise<{ score: number; note: string }> {
  const rcon = server.rcon, A = ([x, y, z]: V3) => ({ x: origin.x + x, y: origin.y + y, z: origin.z + z });
  const inBox = (p: { x: number; y: number; z: number }, b: Box) => { const a = A(b.from), c = A(b.to);
    return p.x >= Math.min(a.x, c.x) && p.x <= Math.max(a.x, c.x) && p.y >= Math.min(a.y, c.y) && p.y <= Math.max(a.y, c.y) && p.z >= Math.min(a.z, c.z) && p.z <= Math.max(a.z, c.z); };
  const blockIs = async (x: number, y: number, z: number, b: string) => /passed/.test(await rcon.cmd(`execute if block ${x} ${y} ${z} minecraft:${b.split("[")[0]}`));
  switch (t.kind) {
    case "has_item": { const n = Number((await rcon.cmd(`clear ${name} minecraft:${t.item} 0`)).match(/(\d+)/)?.[1] ?? 0); return { score: n >= t.count ? 1 : 0, note: `${n}/${t.count} ${t.item}` }; }
    case "entities_in_region": { const n = await countEntities(server, t.entity, origin, t.region, t.filter); return { score: n >= t.count ? 1 : 0, note: `${n}/${t.count} ${t.entity} in region` }; }
    case "entity_count_delta": { const n = (await countEntities(server, t.entity, origin, t.region, t.filter)) - (start[`t${i}`] ?? 0); return { score: n >= t.delta ? 1 : 0, note: `+${n}/${t.delta}` }; }
    case "advancement": { const ok = /passed/.test(await rcon.cmd(`execute if entity @a[name=${name},advancements={${t.id}=true}]`)); return { score: ok ? 1 : 0, note: ok ? "done" : "not done" }; }
    case "dimension": { const d = await rcon.cmd(`data get entity ${name} Dimension`); const ok = d.includes(t.dimension === "end" ? "the_end" : t.dimension === "nether" ? "the_nether" : "overworld"); return { score: ok ? 1 : 0, note: d.split(": ").pop() ?? "" }; }
    case "reached": { const ok = (visited.get(name) ?? []).some((p) => inBox(p, t.region)); return { score: ok ? 1 : 0, note: ok ? "reached" : "not reached" }; }
    case "block_pattern": {
      const s = loadSchematic(t.schematic), at = A(t.at);
      let ok = 0; for (const [x, y, z, st] of s.blocks) if (await blockIs(at.x + x, at.y + y, at.z + z, st)) ok++;
      return { score: Math.min(1, ok / s.blocks.length / t.minMatch), note: `${ok}/${s.blocks.length} blocks match` };
    }
    case "blocks_in_region": {
      const a = A(t.region.from), c = A(t.region.to);
      const [x1, x2, y1, y2, z1, z2] = [Math.min(a.x, c.x), Math.max(a.x, c.x), Math.min(a.y, c.y), Math.max(a.y, c.y), Math.min(a.z, c.z), Math.max(a.z, c.z)];
      if ((x2 - x1 + 1) * (y2 - y1 + 1) * (z2 - z1 + 1) > 4096) return { score: 0, note: "region too large to check in play mode" };
      let n = 0;
      for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) if (await blockIs(x, y, z, t.block)) n++;
      return { score: Math.min(1, n / t.count), note: `${n}/${t.count} ${t.block}` };
    }
    case "chest_delta": {
      const c = A(t.chest), data = await rcon.cmd(`data get block ${c.x} ${c.y} ${c.z} Items`);
      let n = 0; for (const m of data.matchAll(/\{[^{}]*\}/g)) if (m[0].includes(`"minecraft:${t.item}"`)) n += Number(m[0].match(/count: ?(\d+)/)?.[1] ?? 1);
      n -= start[`t${i}`] ?? 0;
      return { score: Math.max(0, Math.min(1, n / t.target)), note: `+${n}/${t.target} ${t.item}` };
    }
    case "answer": {
      const a = (answer ?? "").trim();
      const ok = t.mode === "exact" ? a.toLowerCase() === t.match.toLowerCase() : t.mode === "regex" ? new RegExp(t.match, "i").test(a) : Number(a.match(/-?\d+(\.\d+)?/)?.[0]) === Number(t.match);
      return { score: ok ? 1 : 0, note: `answer ${JSON.stringify(a)}` };
    }
    default: return { score: 0, note: `n/a for human play (${t.kind} needs the agent's perception or a simulation)` };
  }
}

async function grade(name: string, start: Record<string, number>, why: string) {
  const results = [];
  for (const [i, t] of spec.grading.terms.entries()) results.push({ kind: t.kind, weight: t.weight, ...(await gradeTerm(t, i, name, start)) });
  const base = spec.grading.combine === "max" ? Math.max(0, ...results.map((r) => r.weight * r.score))
    : results.reduce((a, r) => a + r.weight * r.score, 0) / results.reduce((a, r) => a + r.weight, 0);
  const health = Number((await server.rcon.cmd(`data get entity ${name} Health`)).match(/data: ([\d.]+)/)?.[1] ?? 0);
  const R = (spec.grading.healthMultiplier ?? true) ? base * Math.min(20, health) / 20 : base;
  for (const r of results) await server.rcon.cmd(`tellraw ${name} ${JSON.stringify({ text: `${r.kind} (w ${r.weight}): ${r.score.toFixed(2)} · ${r.note}`, color: "gray" })}`);
  await server.rcon.cmd(`tellraw ${name} ${JSON.stringify({ text: `R = ${R.toFixed(2)}`, color: "gold", bold: true })}`);
  writeFileSync(`${dir}/trajectory.json`, JSON.stringify({ summary: { runId, env: spec.id, who: `human:${name}`, end: `human play (${why})`, R, base, health, calls: 0,
    grades: results.map((r) => ({ kind: r.kind, weight: r.weight, score: r.score, note: r.note })) }, spec }, null, 2));
  console.log(`[play] graded ${name}: R = ${R.toFixed(2)}`);
}

let start: Record<string, number> = {};
server = await startServer({
  dir: `${dir}/server`, seed: spec.world.seed, port, rconPort: port + 1000, rngSeed, worldFrom,
  levelType: spec.world.type === "normal" ? "normal" : "flat",
  onJoin: (name) => { if (ready) void welcome(name); else pending.push(name); },
  onChat: (name, msg) => {
    if (msg === "!grade") void grade(name, start, "!grade");
    else if (msg.startsWith("!answer ")) { answer = msg.slice(8); void server.rcon.cmd(`tellraw ${name} ${JSON.stringify({ text: "answer recorded", color: "gray" })}`); }
  },
  onLeave: (name) => {
    players.delete(name);
    console.log(`[play] ${name} left`);
    void grade(name, start, "left").catch(() => {});
    if (!players.size) stopTimer = setTimeout(async () => { console.log("[play] nobody playing for 2 minutes: stopping"); await server.stop(); process.exit(0); }, 120_000);
  },
});

// A helper bot loads the site and fixes the origin, then leaves the world to you.
const bot = mineflayer.createBot({ host: "127.0.0.1", port, username: "Agent", auth: "offline", version: MC_VERSION });
await new Promise<void>((ok) => bot.once("spawn", () => ok()));
await new Promise((r) => setTimeout(r, 3000));
const setup = await applySetup(spec, server, bot, { skipPlayer: true });
origin = setup.origin; start = setup.start;
bot.quit();
sampler = setInterval(async () => {
  for (const name of players) {
    const pos = (await server.rcon.cmd(`data get entity ${name} Pos`)).match(/\[([-\d.]+)d, ([-\d.]+)d, ([-\d.]+)d\]/);
    if (pos) (visited.get(name) ?? visited.set(name, []).get(name)!).push({ x: Math.floor(+pos[1]), y: Math.floor(+pos[2]), z: Math.floor(+pos[3]) });
  }
}, 2000);
ready = true;
for (const n of pending.splice(0)) void welcome(n);
console.log(`[play] ${spec.id} ready: join localhost:${port} (LAN: this machine's IP, port ${port})`);
stopTimer = setTimeout(async () => { if (!players.size) { console.log("[play] nobody joined in 10 minutes: stopping"); await server.stop(); process.exit(0); } }, 600_000);
void sampler;
