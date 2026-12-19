import { hardStructure } from "./hardStructures.ts";
// Applying an EnvSpec to a running server, and grading an episode against it.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import type { Bot } from "mineflayer";
import vec3 from "vec3";
import type { EnvSpec, GradeTerm, V3, Box } from "./spec.ts";
import type { Server } from "../server.ts";
import type { AgentState } from "../api.ts";
import { inventoryCounts } from "../api.ts";
import { chat, extractJson } from "../llm.ts";
import { renderIso, type Cell } from "../render.ts";
import { writeFileSync } from "node:fs";

const { Vec3 } = vec3;
export type Origin = { x: number; y: number; z: number };
const abs = (o: Origin, [x, y, z]: V3) => ({ x: o.x + x, y: o.y + y, z: o.z + z });
const boxAbs = (o: Origin, b: Box) => {
  const a = abs(o, b.from), c = abs(o, b.to);
  return { x1: Math.min(a.x, c.x), y1: Math.min(a.y, c.y), z1: Math.min(a.z, c.z), x2: Math.max(a.x, c.x), y2: Math.max(a.y, c.y), z2: Math.max(a.z, c.z) };
};
const selectorBox = (o: Origin, b: Box) => {
  const r = boxAbs(o, b);
  return `x=${r.x1},y=${r.y1},z=${r.z1},dx=${r.x2 - r.x1},dy=${r.y2 - r.y1},dz=${r.z2 - r.z1}`;
};

export function loadSchematic(name: string): { blocks: [number, number, number, string][]; mobs?: [number, number, number, string][]; output?: V3; afk?: V3 } {
  const f = `schematics/${name.replace(/[^a-z0-9_-]/gi, "")}.json`;
  if (!existsSync(f)) throw new Error(`no schematic ${name} in schematics/ (have: ${readdirSync("schematics").join(", ")})`);
  return JSON.parse(readFileSync(f, "utf8"));
}

/** Count entities of a type (optionally in a box) with the server's own selector. */
export async function countEntities(server: Server, entity: string, o?: Origin, region?: Box, filter?: "baby" | "adult" | "named"): Promise<number> {
  const base = `type=minecraft:${entity}${o && region ? "," + selectorBox(o, region) : ""}`;
  let sel = `@e[${base}]`;
  if (filter) {
    // Selectors can't test Age ranges: copy Age (baby < 0) or "has CustomName" into a scratch score, then select on it.
    await server.rcon.cmd("scoreboard objectives add mcenv_f dummy");
    await server.rcon.cmd(filter === "named"
      ? `execute as ${sel} store success score @s mcenv_f run data get entity @s CustomName`
      : `execute as ${sel} store result score @s mcenv_f run data get entity @s Age`);
    sel = `@e[${base},scores={mcenv_f=${filter === "named" ? "1" : filter === "baby" ? "..-1" : "0.."}}]`;
  }
  const r = await server.rcon.cmd(`execute if entity ${sel}`);
  return Number(r.match(/count: (\d+)/i)?.[1] ?? 0);
}

async function chestCount(server: Server, at: { x: number; y: number; z: number }, item: string): Promise<number> {
  const data = await server.rcon.cmd(`data get block ${at.x} ${at.y} ${at.z} Items`);
  let n = 0;
  for (const m of data.matchAll(/\{[^{}]*\}/g)) if (m[0].includes(`"minecraft:${item}"`)) n += Number(m[0].match(/count: ?(\d+)/)?.[1] ?? 1);
  return n;
}

// ---------------------------------------------------------------- setup
const LATE = /^(water|lava|sand|red_sand|gravel|cactus|sugar_cane|.*torch|redstone_wire|.*rail|.*_sapling|wheat|carrots|potatoes|.*_stem|repeater|comparator)/;

// Vanilla refuses a /fill over 32768 blocks, an unloaded position, an unknown block... with only a reply text.
const SETUP_FAIL = /^(Too many blocks|That position is not loaded|Unknown |Incorrect argument|Invalid |Expected |Target position .* is not a container|Unable to )/;
const FILL_MAX = 32768;

/** World settings, setup ops and the player's start. The world is frozen throughout (determinism mod). */
export async function applySetup(spec: EnvSpec, server: Server, bot: Bot, opts: { skipPlayer?: boolean } = {}): Promise<{ origin: Origin; start: Record<string, number>; setupErrors: string[] }> {
  const w = spec.world, setupErrors: string[] = [];
  // Setup commands whose reply says they failed are recorded (they used to vanish, leaving a half-built world).
  const rcon = { cmd: async (c: string) => { const r = await server.rcon.cmd(c); if (SETUP_FAIL.test(r.trim()) && setupErrors.length < 20) setupErrors.push(`${c.slice(0, 120)} → ${r.trim().slice(0, 160)}`); return r; } };
  if (w.dimension !== "overworld") throw new Error(`starting in the ${w.dimension} is not implemented yet`);
  const sp = bot.entity.position.floored();
  const origin: Origin = w.origin === "spawn" ? { x: sp.x, y: sp.y, z: sp.z } : { x: w.origin[0], y: w.origin[1], z: w.origin[2] };
  await rcon.cmd(`difficulty ${w.difficulty}`);
  await rcon.cmd(`time set ${w.time}`);
  await rcon.cmd(`weather ${w.weather} 1000000`);
  for (const [k, v] of Object.entries(w.gamerules)) await rcon.cmd(`gamerule ${k} ${v}`);

  // Setup may reach beyond the chunks loaded around the player: force-load each op's chunks (and wait) before building.
  const loaded = new Set<string>();
  const ensureLoaded = async (x1: number, z1: number, x2: number, z2: number) => {
    const cx1 = Math.floor(x1 / 16), cz1 = Math.floor(z1 / 16), cx2 = Math.floor(x2 / 16), cz2 = Math.floor(z2 / 16);
    const want: [number, number][] = [];
    for (let cx = cx1; cx <= cx2; cx++) for (let cz = cz1; cz <= cz2; cz++) if (!loaded.has(`${cx},${cz}`)) want.push([cx, cz]);
    if (!want.length || want.length > 256) return; // vanilla forceloads at most 256 chunks per command
    await rcon.cmd(`forceload add ${x1} ${z1} ${x2} ${z2}`);
    for (const [cx, cz] of want) {
      for (let i = 0; i < 300 && !/passed/i.test(await server.rcon.cmd(`execute if loaded ${cx * 16} 0 ${cz * 16}`)); i++) await new Promise((r) => setTimeout(r, 100));
      loaded.add(`${cx},${cz}`);
    }
  };
  for (const op of spec.setup) {
    if (op.op === "fill") { const b = boxAbs(origin, op.box); await ensureLoaded(b.x1, b.z1, b.x2, b.z2); }
    else if (op.op === "setblock" || op.op === "container" || op.op === "summon") { const a = abs(origin, op.at); await ensureLoaded(a.x, a.z, a.x, a.z); }
    else if (op.op === "schematic") { const at = abs(origin, op.at), s = loadSchematic(op.name); const xs = s.blocks.map((b) => b[0]), zs = s.blocks.map((b) => b[2]);
      if (xs.length) await ensureLoaded(at.x + Math.min(...xs), at.z + Math.min(...zs), at.x + Math.max(...xs), at.z + Math.max(...zs)); }
    if (op.op === "fill") {
      // Split into slabs of at most FILL_MAX blocks: y layers, and x strips when one layer is already too big.
      const b = boxAbs(origin, op.box), dx = b.x2 - b.x1 + 1, dz = b.z2 - b.z1 + 1;
      const hy = Math.max(1, Math.floor(FILL_MAX / (dx * dz))), wx = dx * dz > FILL_MAX ? Math.max(1, Math.floor(FILL_MAX / dz)) : dx;
      for (let y = b.y1; y <= b.y2; y += hy) for (let x = b.x1; x <= b.x2; x += wx)
        await rcon.cmd(`fill ${x} ${y} ${b.z1} ${Math.min(b.x2, x + wx - 1)} ${Math.min(b.y2, y + hy - 1)} ${b.z2} minecraft:${op.block}`);
    }
    else if (op.op === "setblock") { const a = abs(origin, op.at); await rcon.cmd(`setblock ${a.x} ${a.y} ${a.z} minecraft:${op.block}`); }
    else if (op.op === "schematic") {
      const s = loadSchematic(op.name), at = abs(origin, op.at);
      const order = [...s.blocks.filter((b) => !LATE.test(b[3])), ...s.blocks.filter((b) => LATE.test(b[3]))];
      for (const [x, y, z, st] of order) await rcon.cmd(`setblock ${at.x + x} ${at.y + y} ${at.z + z} minecraft:${st}`);
      for (const [x, y, z, t] of s.mobs ?? []) await rcon.cmd(`summon minecraft:${t} ${at.x + x + 0.5} ${at.y + y} ${at.z + z + 0.5}`);
    } else if (op.op === "summon") {
      if (op.leashedToPlayer) throw new Error("summon leashedToPlayer is not implemented yet: give the player a lead instead");
      const a = abs(origin, op.at), nbt: string[] = [];
      if (op.baby) nbt.push("Age:-24000");
      if (op.noAI) nbt.push("NoAI:1b");
      if (op.name) nbt.push(`CustomName:${JSON.stringify(op.name)}`);
      for (let i = 0; i < (op.count ?? 1); i++) await rcon.cmd(`summon minecraft:${op.entity} ${a.x + 0.5} ${a.y} ${a.z + 0.5}${nbt.length ? ` {${nbt.join(",")}}` : ""}`);
    } else if (op.op === "container") {
      const a = abs(origin, op.at);
      for (const [i, it] of op.items.entries()) await rcon.cmd(`item replace block ${a.x} ${a.y} ${a.z} container.${i} with minecraft:${it.item} ${it.count}`);
    } else if (op.op === "clear_items") await rcon.cmd("kill @e[type=item]");
  }

  if (loaded.size) await server.rcon.cmd("forceload remove all"); // built: back to vanilla chunk loading for play
  if (!opts.skipPlayer) await applyPlayerStart(spec, server, origin, "Agent");
  if (setupErrors.length) console.log(`[env] setup: ${setupErrors.length} command(s) failed:\n  ${setupErrors.join("\n  ")}`);

  // Baselines for delta terms.
  const start: Record<string, number> = {};
  for (const [i, t] of spec.grading.terms.entries()) {
    if (t.kind === "entity_count_delta") start[`t${i}`] = await countEntities(server, t.entity, origin, t.region, t.filter);
    if (t.kind === "chest_delta") start[`t${i}`] = await chestCount(server, abs(origin, t.chest), t.item);
  }
  return { origin, start, setupErrors };
}

/** The env's player start for any player (the agent, or a human in play mode). The world is frozen meanwhile. */
export async function applyPlayerStart(spec: EnvSpec, server: Server, origin: Origin, name: string) {
  const rcon = server.rcon, p = spec.player;
  const at = p.spawn === "origin" ? origin : abs(origin, p.spawn);
  await rcon.cmd(`gamemode ${p.gamemode} ${name}`);
  await rcon.cmd(`tp ${name} ${at.x + 0.5} ${at.y} ${at.z + 0.5}`);
  await rcon.cmd(`clear ${name}`);
  for (const it of p.inventory) await rcon.cmd(`give ${name} minecraft:${it.item} ${it.count}`);
  for (const [slot, item] of Object.entries(p.armor ?? {})) await rcon.cmd(`item replace entity ${name} armor.${slot} with minecraft:${item}`);
  await rcon.cmd(`xp set ${name} ${p.xpLevels ?? 0} levels`);
  await rcon.cmd(`effect clear ${name}`);
  for (const e of p.effects ?? []) await rcon.cmd(`effect give ${name} minecraft:${e.effect} ${e.seconds} ${e.amplifier ?? 0}`);
  if (p.health < 20) await rcon.cmd(`damage ${name} ${20 - p.health} minecraft:generic`);
  if (p.food < 20) {
    const food = async () => Number((await rcon.cmd(`data get entity ${name} foodLevel`)).match(/data: (\d+)/)?.[1] ?? 20);
    await rcon.cmd(`effect give ${name} minecraft:hunger 60 255 true`);
    for (let i = 0; i < 100 && (await food()) > p.food; i++) { await rcon.cmd("tick step 10"); await new Promise((r) => setTimeout(r, 600)); }
    await rcon.cmd(`effect clear ${name} minecraft:hunger`);
  }
  await new Promise((r) => setTimeout(r, 1000));
}

// ---------------------------------------------------------------- grading
export type EpisodeRecord = {
  st: AgentState;
  visited: { x: number; y: number; z: number }[]; // sampled player positions
  answer: string | null;
  alive: boolean;
  start: Record<string, number>;
};

/** Region as text layers for the judge (top view per y, one char per block). */
function regionText(bot: Bot, o: Origin, region: Box): string {
  const r = boxAbs(o, region), sym = new Map<string, string>(), chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const out: string[] = [];
  for (let y = r.y1; y <= r.y2; y++) {
    const rows: string[] = []; let any = false;
    for (let z = r.z1; z <= r.z2; z++) {
      let row = "";
      for (let x = r.x1; x <= r.x2; x++) {
        const b = bot.blockAt(new Vec3(x, y, z));
        if (!b || b.name === "air") { row += "."; continue; }
        any = true;
        if (!sym.has(b.name)) sym.set(b.name, chars[sym.size % chars.length]);
        row += sym.get(b.name);
      }
      rows.push(row);
    }
    if (any) out.push(`y=${y - o.y}\n${rows.join("\n")}`);
  }
  return out.join("\n\n") + "\nlegend: " + [...sym].map(([n, c]) => `${c}=${n}`).join(", ");
}

/** Cells of a region in the world (for rendering). */
export function regionCells(bot: Bot, o: Origin, region: Box): Cell[] {
  const r = boxAbs(o, region), cells: Cell[] = [];
  for (let x = r.x1; x <= r.x2; x++) for (let y = r.y1; y <= r.y2; y++) for (let z = r.z1; z <= r.z2; z++) {
    const b = bot.blockAt(new Vec3(x, y, z));
    if (b && b.name !== "air") cells.push([x, y, z, b.name]);
  }
  return cells;
}
const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;

/** Visual judge: isometric renders (real textures) of the build and the reference builds, scored by the model. */
async function judge(t: Extract<GradeTerm, { kind: "judge" }>, bot: Bot, o: Origin, saveDir?: string, tag = "judge"): Promise<{ score: number; note: string }> {
  // Include one layer of ground under the region so the build sits on something.
  const region = { from: [t.region.from[0], t.region.from[1] - 1, t.region.from[2]] as V3, to: t.region.to };
  const build = renderIso(regionCells(bot, o, region));
  if (saveDir) writeFileSync(`${saveDir}/${tag}.png`, build);
  const refs: { name: string; png: Buffer }[] = [];
  for (const name of t.references ?? []) {
    try { const s = loadSchematic(name); refs.push({ name, png: renderIso(s.blocks.map(([x, y, z, st]) => [x, y, z, st.split("[")[0]] as Cell)) }); } catch {}
  }
  const content: any[] = [
    { type: "text", text: `You judge a Minecraft build from two isometric views (from the south-east and the north-west), rendered with the real block textures. Rubric: ${t.rubric}${refs.length ? `\nAfter the build come ${refs.length} reference build(s) for comparison.` : ""}\n\nThe build:` },
    { type: "image_url", image_url: { url: dataUrl(build) } },
    ...refs.flatMap((r) => [{ type: "text", text: `Reference "${r.name}":` }, { type: "image_url", image_url: { url: dataUrl(r.png) } }]),
    { type: "text", text: 'Answer with JSON only: {"score": 0-10, "reason": "..."}' },
  ];
  const scores: number[] = [], reasons: string[] = [];
  // An unparseable answer is re-drawn (up to twice the sample count), so the median is over the intended number of votes.
  const want = t.samples ?? 3;
  for (let i = 0; i < 2 * want && scores.length < want; i++) {
    const r = await chat([{ role: "user", content }], { effort: "low", maxTokens: 3000 });
    try { const j = extractJson(r.content || r.reasoning) as any; if (typeof j.score === "number") { scores.push(Math.max(0, Math.min(10, j.score))); reasons.push(String(j.reason ?? "")); } } catch {}
  }
  if (!scores.length) return { score: 0, note: "judge gave no score" };
  // True median: with an even count, the mean of the two middle votes (taking the upper one turned a 0/10 split into a full pass).
  const sorted = [...scores].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  const med = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const near = scores.reduce((b, x, i) => (Math.abs(x - med) < Math.abs(scores[b] - med) ? i : b), 0);
  return { score: med / 10, note: `visual judge ${scores.join(", ")} (median ${med}): ${reasons[near]?.slice(0, 200)}` };
}

export async function gradeTerm(t: GradeTerm, i: number, spec: EnvSpec, ep: EpisodeRecord, server: Server, bot: Bot, o: Origin, saveDir?: string): Promise<{ score: number; note: string }> {
  const inv = inventoryCounts(bot);
  switch (t.kind) {
    case "has_item": { const n = inv.get(t.item) ?? 0; return { score: n >= t.count ? 1 : 0, note: `${n}/${t.count} ${t.item}` }; }
    case "ever_had": { const n = ep.st.maxHeld.get(t.item) ?? 0; return { score: n >= t.count ? 1 : 0, note: `max held ${n}/${t.count}` }; }
    case "ever_saw": return { score: ep.st.everSaw.has(t.block) ? 1 : 0, note: ep.st.everSaw.has(t.block) ? "seen" : "not seen" };
    case "entities_in_region": { const n = await countEntities(server, t.entity, o, t.region, t.filter); return { score: n >= t.count ? 1 : 0, note: `${n}/${t.count} ${t.entity} in region` }; }
    case "entity_count_delta": { const n = (await countEntities(server, t.entity, o, t.region, t.filter)) - (ep.start[`t${i}`] ?? 0); return { score: n >= t.delta ? 1 : 0, note: `+${n}/${t.delta} ${t.entity}` }; }
    case "advancement": {
      await server.rcon.cmd("save-all flush");
      const uuid = (bot.players["Agent"] as any)?.uuid;
      // 26.1 keeps player advancements under world/players/; older versions used world/advancements/.
      const f = [`${server.dir}/world/players/advancements/${uuid}.json`, `${server.dir}/world/advancements/${uuid}.json`].find(existsSync) ?? "";
      const done = existsSync(f) && !!JSON.parse(readFileSync(f, "utf8"))[t.id]?.done;
      return { score: done ? 1 : 0, note: done ? "done" : "not done" };
    }
    case "dimension": { const d = String(bot.game.dimension); const ok = d.endsWith(t.dimension === "end" ? "the_end" : t.dimension === "nether" ? "the_nether" : "overworld"); return { score: ok ? 1 : 0, note: d }; }
    case "reached": { const r = boxAbs(o, t.region); const ok = ep.visited.some((p) => p.x >= r.x1 && p.x <= r.x2 && p.y >= r.y1 && p.y <= r.y2 && p.z >= r.z1 && p.z <= r.z2); return { score: ok ? 1 : 0, note: ok ? "reached" : "not reached" }; }
    case "block_pattern": {
      const s = loadSchematic(t.schematic), at = abs(o, t.at);
      const ok = s.blocks.filter(([x, y, z, st]) => bot.blockAt(new Vec3(at.x + x, at.y + y, at.z + z))?.name === st.split("[")[0]).length;
      const frac = ok / s.blocks.length;
      return { score: Math.min(1, frac / t.minMatch), note: `${ok}/${s.blocks.length} blocks match` };
    }
    case "blocks_in_region": {
      const r = boxAbs(o, t.region); let n = 0;
      for (let x = r.x1; x <= r.x2; x++) for (let y = r.y1; y <= r.y2; y++) for (let z = r.z1; z <= r.z2; z++) if (bot.blockAt(new Vec3(x, y, z))?.name === t.block) n++;
      return { score: Math.min(1, n / t.count), note: `${n}/${t.count} ${t.block}` };
    }
    case "chest_delta": { const n = (await chestCount(server, abs(o, t.chest), t.item)) - (ep.start[`t${i}`] ?? 0); return { score: Math.max(0, Math.min(1, n / t.target)), note: `+${n}/${t.target} ${t.item}` }; }
    case "sim_chest": {
      const rcon = server.rcon;
      if (t.afk) { const a = abs(o, t.afk); await rcon.cmd(`tp Agent ${a.x + 0.5} ${a.y} ${a.z + 0.5}`); }
      await rcon.cmd("gamemode creative Agent");
      if (t.randomTickSpeed !== undefined) await rcon.cmd(`gamerule random_tick_speed ${t.randomTickSpeed}`);
      const before = await chestCount(server, abs(o, t.chest), t.item);
      const t0 = Number((await rcon.cmd("time query gametime")).match(/(\d+)/)?.[1] ?? 0);
      await rcon.cmd("tick unfreeze"); await rcon.cmd(`tick sprint ${t.ticks}`);
      const deadline = Date.now() + 15 * 60_000;
      while (Date.now() < deadline && Number((await rcon.cmd("time query gametime")).match(/(\d+)/)?.[1] ?? 0) - t0 < t.ticks) await new Promise((r) => setTimeout(r, 2000));
      await rcon.cmd("tick freeze");
      const n = (await chestCount(server, abs(o, t.chest), t.item)) - before;
      return { score: Math.min(1, n / t.target), note: `${n}/${t.target} ${t.item} in ${t.ticks} ticks` };
    }
    case "answer": {
      const a = (ep.answer ?? "").trim();
      let ok = false;
      if (t.mode === "exact") ok = a.toLowerCase() === t.match.toLowerCase();
      else if (t.mode === "regex") ok = new RegExp(t.match, "i").test(a);
      else { const num = a.match(/-?\d+(\.\d+)?/)?.[0]; ok = num !== undefined && Number(num) === Number(t.match); }
      return { score: ok ? 1 : 0, note: `answer ${JSON.stringify(a.slice(0, 80))}` };
    }
    case "judge": return judge(t, bot, o, saveDir, `judge-${i}`);
  }
}

/** Task reward R (before the shortness bonus): combined terms × health/20. */
export async function gradeEpisode(spec: EnvSpec, ep: EpisodeRecord, server: Server, bot: Bot, o: Origin, saveDir?: string) {
  // Simulations change the world, so they run last.
  const order = spec.grading.terms.map((t, i) => ({ t, i })).sort((a, b) => Number(a.t.kind === "sim_chest") - Number(b.t.kind === "sim_chest"));
  const results: { term: GradeTerm; score: number; note: string }[] = [];
  for (const { t, i } of order) {
    // All retests and new groups only. Keep the current step 4 batch consistent.
    const url = process.env.LLM_URL ?? "";
    const hard = url.includes("/t/mc-dppo-2-hard-eval0001-") || url.includes("/t/mc-dppo-2-hard-s0005-");
    const direct = hard && t.kind==="judge" && i===1
      ? hardStructure(spec,(x,y,z)=>bot.blockAt(new Vec3(o.x+x,o.y+y,o.z+z)),results[0]?.score??0)
      : null;
    results[i] = {term:t, ...(direct ?? await gradeTerm(t,i,spec,ep,server,bot,o,saveDir))};
  }
  if (spec.grading.preserveSetupBlocks) {
    for (const op of spec.setup) {
      if (op.op !== "setblock" && op.op !== "fill") continue;
      const b = boxAbs(o, op.op === "fill" ? op.box : {from: op.at, to: op.at});
      for (let x=b.x1; x<=b.x2; x++) for (let y=b.y1; y<=b.y2; y++) for (let z=b.z1; z<=b.z2; z++) {
        if (bot.blockAt(new Vec3(x,y,z))?.name !== op.block.split("[")[0]) {
          for (const r of results) {
            r.score = 0;
            r.note += ` · missing ${op.block} at ${x},${y},${z}`;
          }
          return {R: 0, base: 0, health: ep.alive ? bot.health : 0, results};
        }
      }
    }
  }
  const base = spec.grading.combine === "max"
    ? Math.max(0, ...results.map((r) => r.term.weight * r.score))
    : results.reduce((a, r) => a + r.term.weight * r.score, 0) / results.reduce((a, r) => a + r.term.weight, 0);
  const health = ep.alive ? bot.health : 0;
  const R = (spec.grading.healthMultiplier ?? true) ? base * Math.max(0, Math.min(20, health)) / 20 : base;
  return { R, base, health, results };
}
