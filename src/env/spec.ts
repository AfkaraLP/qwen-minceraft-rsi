// EnvSpec: everything needed to set up, run and grade one environment. Generated envs are only ever this data,
// produced by the authoring API (builder.ts), never code, so a generator can't write a reward it can game.
import { mcData } from "../task.ts";

export type V3 = [number, number, number];
/** Box between two corners (inclusive). Coordinates in a spec are relative to the site origin (see world.origin). */
export type Box = { from: V3; to: V3 };

export type WorldSpec = {
  /** normal: vanilla terrain from the seed. flat: superflat grass. void: empty (setup builds everything). */
  type: "normal" | "flat" | "void";
  seed: string;
  /** In-game randomness shared by all rollouts of this env (mcenv-determinism mod). Default: hash of the id. */
  rngSeed?: number;
  dimension: "overworld" | "nether" | "end";
  difficulty: "peaceful" | "easy" | "normal" | "hard";
  time: "day" | "noon" | "sunset" | "night" | "midnight" | number;
  weather: "clear" | "rain" | "thunder";
  /** 26.1 snake_case gamerules, e.g. { spawn_mobs: false, random_tick_speed: 3 }. */
  gamerules: Record<string, boolean | number>;
  /** Where the site origin is: the world spawn (surface), or absolute coordinates. */
  origin: "spawn" | V3;
  /** A downloaded world save (zip URL) to start in instead of generating one; type and seed are then ignored.
   *  Must be Java Edition, 26.1 or older (older worlds are upgraded on load). */
  map?: { url: string; note?: string };
};

/** Ordered world-setup steps, run by the env (RCON) before the agent starts. Coordinates relative to the origin. */
export type SetupOp =
  | { op: "fill"; box: Box; block: string }
  | { op: "setblock"; at: V3; block: string }
  | { op: "schematic"; name: string; at: V3; rotate?: 0 | 1 | 2 | 3 } // from schematics/ (verified library)
  | { op: "summon"; entity: string; at: V3; count?: number; baby?: boolean; name?: string; leashedToPlayer?: boolean; noAI?: boolean }
  | { op: "container"; at: V3; items: { item: string; count: number }[] } // fill a chest/barrel placed earlier
  | { op: "clear_items" }; // remove dropped items (after building with gravity blocks etc.)

export type PlayerSpec = {
  /** Relative to the origin; "origin" = stand on the origin. */
  spawn: "origin" | V3;
  gamemode: "survival" | "adventure" | "creative";
  inventory: { item: string; count: number }[];
  armor?: Partial<Record<"head" | "chest" | "legs" | "feet", string>>;
  health: number; // 1..20
  food: number; // 0..20
  xpLevels?: number;
  effects?: { effect: string; seconds: number; amplifier?: number }[];
};

export type ToolName = "survival" | "design" | "web_search" | "answer";
export type AgentSpec = {
  tools: ToolName[];
  /** Tokens per rollout (hardware limit), and per model call. */
  budgetTokens: number;
  turnCap: number;
};

/** Grading terms. Task reward R = weighted combination (see GradingSpec), each term scored 0..1. */
export type GradeTerm = { weight: number; label?: string } & (
  | { kind: "has_item"; item: string; count: number } // in inventory at the end
  | { kind: "ever_had"; item: string; count: number } // held at any point
  | { kind: "ever_saw"; block: string } // in the agent's line of sight at some point
  | { kind: "entities_in_region"; entity: string; region: Box; count: number; filter?: "baby" | "adult" | "named" } // e.g. chicken led into a pen
  | { kind: "entity_count_delta"; entity: string; region?: Box; delta: number; filter?: "baby" | "adult" } // breeding: n more than at start
  | { kind: "advancement"; id: string } // e.g. "minecraft:story/enter_the_end", "minecraft:husbandry/breed_an_animal"
  | { kind: "dimension"; dimension: "overworld" | "nether" | "end" } // agent is in it at the end
  | { kind: "reached"; region: Box } // agent stood in the region at some point
  | { kind: "block_pattern"; schematic: string; at: V3; minMatch: number } // fraction of the schematic's blocks that match (score scales to minMatch)
  | { kind: "blocks_in_region"; region: Box; block: string; count: number } // e.g. 20 replanted wheat
  | { kind: "sim_chest"; item: string; chest: V3; ticks: number; randomTickSpeed?: number; afk?: V3; target: number } // farm output
  | { kind: "chest_delta"; item: string; chest: V3; target: number } // items the agent put in a chest (reharvesting)
  | { kind: "answer"; match: string; mode: "exact" | "regex" | "number" } // final answer (web search tasks)
  | { kind: "judge"; rubric: string; region: Box; references?: string[]; samples?: number } // visual judge: textured renders of the region (+ references), median of samples
);

export type GradingSpec = {
  terms: GradeTerm[];
  /** max: highest satisfied milestone (progress-style tasks). weighted: Σ weight·score / Σ weight (multi-criteria tasks). */
  combine: "max" | "weighted";
  /** × health/20 at the end (default true): dying zeroes the reward. */
  healthMultiplier?: boolean;
  /** Check final block types for non-overlapping setblock and fill setups. */
  preserveSetupBlocks?: boolean;
};

export type ReviewStatus = "unscored" | "pending" | "saturated" | "too_hard" | "env_issue" | "grader_issue" | "approved" | "rejected" | "sent_back";

export type EnvSpec = {
  schema: 2;
  id: string;
  family: string;
  /** What the agent is told. Every requirement in it must be checked by a grading term. */
  goal: string;
  world: WorldSpec;
  setup: SetupOp[];
  player: PlayerSpec;
  agent: AgentSpec;
  grading: GradingSpec;
  /** Difficulty settings the easing step may turn (documented, e.g. { "kit": "add stone_pickaxe" }). */
  knobs?: Record<string, string>;
  /** For sub-envs split from a harder env, and the parent's list of its parts. */
  parent?: string;
  subEnvs?: string[];
  /** review: unscored (no rollouts yet, never shown for review) → scoring sets pending (good signal: awaiting human
   *  review), saturated or too_hard. Only the human sets approved / rejected / sent_back. */
  provenance: { source: "handwritten" | "generated"; author?: string; review: ReviewStatus; notes?: string };
};

// ---------------------------------------------------------------- validation
const blockName = (s: string) => s.replace(/^minecraft:/, "").split(/[[{]/)[0];
const isBlock = (s: string) => !!mcData.blocksByName[blockName(s)];
const isItem = (s: string) => !!mcData.itemsByName[s.replace(/^minecraft:/, "")];
const isEntity = (s: string) => !!mcData.entitiesByName[s.replace(/^minecraft:/, "")];
/** "unknown item hoe (did you mean wooden_hoe, stone_hoe, iron_hoe?)" */
function suggest(name: string, kind: "item" | "block" | "entity"): string {
  const pool = Object.keys(kind === "item" ? mcData.itemsByName : kind === "block" ? mcData.blocksByName : mcData.entitiesByName);
  const n = String(name).replace(/^minecraft:/, "").split(/[[{]/)[0];
  const parts = n.split("_").filter((w) => w.length > 2);
  const score = (p: string) => (p.includes(n) ? 10 : 0) + parts.filter((w) => p.split("_").includes(w)).length;
  const best = Math.max(0, ...pool.map(score));
  const hits = best ? pool.filter((p) => score(p) === best).sort((a, b) => a.length - b.length).slice(0, 4) : [];
  const note = kind === "item" && mcData.blocksByName[n] ? ` (${n} is a block, not an item: use the item that places it)` : "";
  return `unknown ${kind} "${name}"${note}${hits.length ? ` (did you mean ${hits.join(", ")}?)` : ""}`;
}
const isV3 = (v: any) => Array.isArray(v) && v.length === 3 && v.every(Number.isInteger);
const isBox = (b: any) => b && isV3(b.from) && isV3(b.to);
const BANNED_BLOCKS = /^(command_block|chain_command_block|repeating_command_block|structure_block|jigsaw)$/;

/** Problems with a spec; empty = valid. Checks shape, ids, ranges and grading sanity, not solvability. */
const CONTAINER = /(^|_)(chest|barrel|shulker_box|hopper|dispenser|dropper|furnace|smoker|brewing_stand)$/;
/** Every gamerule the 26.1 server accepts (from its own `gamerule` command parser). */
const GAMERULES = new Set([
  "advance_time", "advance_weather", "allow_entering_nether_using_portals", "block_explosion_drop_decay",
  "command_block_output", "command_blocks_work", "drowning_damage", "elytra_movement_check",
  "ender_pearls_vanish_on_death", "entity_drops", "fall_damage", "fire_damage", "fire_spread_radius_around_player",
  "forgive_dead_players", "freeze_damage", "global_sound_events", "immediate_respawn", "keep_inventory",
  "lava_source_conversion", "limited_crafting", "locator_bar", "log_admin_commands", "max_block_modifications",
  "max_command_forks", "max_command_sequence_length", "max_entity_cramming", "max_snow_accumulation_height",
  "mob_drops", "mob_explosion_drop_decay", "mob_griefing", "player_movement_check",
  "players_nether_portal_creative_delay", "players_nether_portal_default_delay", "players_sleeping_percentage",
  "projectiles_can_break_blocks", "pvp", "raids", "random_tick_speed", "reduced_debug_info", "respawn_radius",
  "send_command_feedback", "show_advancement_messages", "show_death_messages", "spawn_mobs", "spawn_monsters",
  "spawn_patrols", "spawn_phantoms", "spawn_wandering_traders", "spawn_wardens", "spectators_generate_chunks",
  "spread_vines", "tnt_explodes", "tnt_explosion_drop_decay", "universal_anger", "water_source_conversion"
]);

export function validateEnv(e: any): string[] {
  const p: string[] = [];
  if (!e || typeof e !== "object") return ["not an object"];
  if (e.schema !== 2) p.push("schema must be 2");
  for (const k of ["id", "family", "goal"]) if (typeof e[k] !== "string" || !e[k]) p.push(`${k} missing`);
  if (e.id && !/^[a-z0-9][a-z0-9-]*$/.test(e.id)) p.push("id must be kebab-case");
  // A non-numeric budget makes run.ts's budget check NaN: the rollout would never stop.
  if (!(Number.isFinite(e.agent?.budgetTokens) && e.agent.budgetTokens > 0)) p.push(`agent.budgetTokens must be a positive number (builder: .budget(32000, 6000)), got ${JSON.stringify(e.agent?.budgetTokens)}`);
  if (!(Number.isFinite(e.agent?.turnCap) && e.agent.turnCap > 0)) p.push(`agent.turnCap must be a positive number, got ${JSON.stringify(e.agent?.turnCap)}`);
  const w = e.world;
  for (const k of Object.keys(w?.gamerules ?? {})) {
    if (/[A-Z]/.test(k)) p.push(`world.gamerules: "${k}" is a pre-26.1 name; 26.1 gamerules are snake_case (e.g. spawn_mobs, advance_weather, random_tick_speed)`);
    else if (!GAMERULES.has(k.replace(/^minecraft:/, ""))) p.push(`world.gamerules: "${k}" is not a 26.1 gamerule (the server rejects it); valid names: ${[...GAMERULES].join(", ")}`);
  }
  if (!w) p.push("world missing");
  else {
    if (!["normal", "flat", "void"].includes(w.type)) p.push("world.type: normal | flat | void");
    if (typeof w.seed !== "string") p.push("world.seed must be a string");
    if (!["overworld", "nether", "end"].includes(w.dimension)) p.push("world.dimension");
    if (!["peaceful", "easy", "normal", "hard"].includes(w.difficulty)) p.push("world.difficulty");
    if (!(w.origin === "spawn" || isV3(w.origin))) p.push('world.origin: "spawn" or [x,y,z]');
    if (w.map !== undefined && !(typeof w.map?.url === "string" && /^https?:\/\//.test(w.map.url))) p.push("world.map.url must be an http(s) URL of a world zip");
  }
  for (const [i, s] of (e.setup ?? []).entries()) {
    const at = `setup[${i}] ${s?.op}`;
    if (s.op === "fill" && !isBox(s.box)) p.push(`${at}: box must be {from:[x,y,z], to:[x,y,z]} with integers, got ${JSON.stringify(s.box)}`);
    else if (s.op === "fill" && !isBlock(s.block)) p.push(`${at}: ${suggest(s.block, "block")}`);
    else if (s.op === "setblock" && !isV3(s.at)) p.push(`${at}: at must be [x,y,z] integers, got ${JSON.stringify(s.at)}`);
    else if (s.op === "setblock" && !isBlock(s.block)) p.push(`${at}: ${suggest(s.block, "block")}`);
    else if (s.op === "schematic" && !(typeof s.name === "string" && isV3(s.at))) p.push(`${at}: needs name and at`);
    else if (s.op === "summon" && !isEntity(s.entity)) p.push(`${at}: ${suggest(s.entity, "entity")}`);
    else if (s.op === "summon" && !isV3(s.at)) p.push(`${at}: at must be [x,y,z] integers`);
    else if (s.op === "container" && !isV3(s.at)) p.push(`${at}: at must be [x,y,z] integers`);
    else if (s.op === "container") for (const it of s.items ?? []) { if (!isItem(it.item)) p.push(`${at}: ${suggest(it.item, "item")}`); }
    else if (!["fill", "setblock", "schematic", "summon", "container", "clear_items"].includes(s.op)) p.push(`${at}: unknown op`);
    // container fills an existing block entity: an earlier setblock/fill must have put a chest/barrel/... there
    if (s.op === "container" && isV3(s.at) && !e.world?.map) {
      const earlier = (e.setup ?? []).slice(0, i);
      const [x, y, z] = s.at;
      const placed = earlier.some((o: any) => o.op === "schematic"
        || (o.op === "setblock" && isV3(o.at) && CONTAINER.test(blockName(o.block)) && o.at[0] === x && o.at[1] === y && o.at[2] === z)
        || (o.op === "fill" && isBox(o.box) && CONTAINER.test(blockName(o.block)) && [0, 1, 2].every((k) => Math.min(o.box.from[k], o.box.to[k]) <= s.at[k] && s.at[k] <= Math.max(o.box.from[k], o.box.to[k]))));
      if (!placed) p.push(`${at}: no chest/barrel is placed at [${s.at}] by an earlier setup op; add .setblock([${s.at}], "chest") before .container(...)`);
    }
    if ((s.block && BANNED_BLOCKS.test(blockName(s.block)))) p.push(`${at}: ${s.block} not allowed`);
  }
  const pl = e.player;
  if (!pl) p.push("player missing");
  else {
    for (const it of pl.inventory ?? []) {
      if (!isItem(it.item)) p.push(`player.inventory: ${suggest(it.item, "item")}`);
      else if (!(it.count >= 1)) p.push(`player.inventory: ${it.item} count must be >= 1`);
    }
    if (!(pl.health >= 1 && pl.health <= 20)) p.push("player.health 1..20");
    if (!(pl.food >= 0 && pl.food <= 20)) p.push("player.food 0..20");
  }
  const ag = e.agent;
  if (!ag || !Array.isArray(ag.tools) || !ag.tools.length) p.push("agent.tools missing");
  else for (const t of ag.tools) if (!["survival", "design", "web_search", "answer"].includes(t)) p.push(`agent.tools: each must be "survival" | "design" | "web_search" | "answer" (builder: .tools("survival", "design")), got ${JSON.stringify(t)}`);
  const g = e.grading;
  if (!g || !Array.isArray(g.terms) || !g.terms.length) p.push("grading.terms missing");
  else {
    for (const [i, t] of g.terms.entries()) {
      const at = `grading[${i}] ${t?.kind}`;
      if (!(t.weight > 0 && t.weight <= 1)) p.push(`${at}: weight in (0, 1]`);
      if ((t.kind === "has_item" || t.kind === "ever_had" || t.kind === "sim_chest" || t.kind === "chest_delta") && !isItem(t.item)) p.push(`${at}: ${suggest(t.item, "item")}`);
      if ((t.kind === "ever_saw" || t.kind === "blocks_in_region") && !isBlock(t.block)) p.push(`${at}: ${suggest(t.block, "block")}`);
      if ((t.kind === "entities_in_region" || t.kind === "entity_count_delta") && !isEntity(t.entity)) p.push(`${at}: ${suggest(t.entity, "entity")}`);
      if ((t.kind === "entities_in_region" || t.kind === "entity_count_delta") && t.filter !== undefined && !["baby", "adult", "named"].includes(t.filter)) p.push(`${at}: filter must be "baby", "adult" or "named" (a string), got ${JSON.stringify(t.filter)}`);
      if ((t.kind === "entities_in_region" || t.kind === "reached" || t.kind === "blocks_in_region" || t.kind === "judge") && !isBox(t.region)) p.push(`${at}: needs region`);
      if (t.kind === "answer" && !(ag?.tools ?? []).includes("answer")) p.push(`${at}: needs the "answer" tool`);
      if (t.kind === "judge" && t.references != null && !(Array.isArray(t.references) && t.references.every((r: unknown) => typeof r === "string"))) p.push(`${at}: references must be a list of schematic names (builder: .judge(rubric, from, to, [], weight)), got ${JSON.stringify(t.references)}`);
      // match is the expected answer, not the question: in "number" mode it is compared as a number, so it must be one
      if (t.kind === "answer" && t.mode === "number" && !/^-?\d+(\.\d+)?$/.test(String(t.match ?? "").trim())) p.push(`${at}: mode "number" needs match to be the expected number (e.g. "4"), got ${JSON.stringify(t.match)}`);
      if (t.kind === "answer" && t.mode === "regex") { try { new RegExp(String(t.match)); } catch { p.push(`${at}: match is not a valid regex: ${JSON.stringify(t.match)}`); } }
      if (t.kind === "entities_in_region" && !(t.count >= 1)) p.push(`${at}: count must be >= 1 (a count of 0 is true for a do-nothing agent; to reward kills, check their drops)`);
      if (t.kind === "entity_count_delta" && !(t.delta >= 1)) p.push(`${at}: delta must be >= 1`);
      if ((t.kind === "entities_in_region" || t.kind === "entity_count_delta") && /^(minecraft:)?player$/.test(t.entity)) p.push(`${at}: to check where the agent went, use reached(from, to)`);
      if (t.kind === "judge" && !t.rubric) p.push(`${at}: needs a rubric`);
    }
    if (g.combine === "max" && !g.terms.some((t: any) => t.weight === 1)) p.push("combine max: the main goal term must have weight 1");
    // A goal already met at the start gives no signal.
    for (const t of g.terms) if (t.kind === "has_item" && t.weight === 1 && (pl?.inventory ?? []).some((i: any) => i.item === t.item && i.count >= t.count))
      p.push(`main goal ${t.item} is already in the start inventory`);
  }
  return p;
}
