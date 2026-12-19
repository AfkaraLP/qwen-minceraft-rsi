// Authoring API for envs. The ideation model writes JS against this (code mode, like everything else); the result is
// a validated EnvSpec. Everything has defaults, so short code gives a complete spec.
import type { EnvSpec, GradeTerm, SetupOp, V3, ToolName, WorldSpec, PlayerSpec } from "./spec.ts";
import { validateEnv } from "./spec.ts";

export function newEnv(id: string, family: string, goal: string) {
  const spec: EnvSpec = {
    schema: 2, id, family, goal,
    world: { type: "normal", seed: String(Math.floor(Math.random() * 1e9)), dimension: "overworld", difficulty: "normal", time: "day", weather: "clear", gamerules: {}, origin: "spawn" },
    setup: [],
    player: { spawn: "origin", gamemode: "survival", inventory: [], health: 20, food: 20 },
    agent: { tools: ["survival"], budgetTokens: 32000, turnCap: 6000 },
    grading: { terms: [], combine: "max", healthMultiplier: true },
    provenance: { source: "generated", review: "unscored" },
  };
  const term = (t: GradeTerm) => { spec.grading.terms.push(t); return env; };
  const box = (from: V3, to: V3) => ({ from, to });
  const env = {
    // ---- world and start
    world(w: Partial<WorldSpec>) { Object.assign(spec.world, w); return env; },
    gamerule(name: string, value: boolean | number) { spec.world.gamerules[name] = value; return env; },
    player(p: Partial<PlayerSpec>) { Object.assign(spec.player, p); return env; },
    give(item: string, count = 1) { spec.player.inventory.push({ item, count }); return env; },
    tools(...t: ToolName[]) { spec.agent.tools = t; return env; },
    budget(tokens: number, turnCap = 6000) { if (!Number.isInteger(turnCap) || turnCap < 512) throw new Error("turnCap is a token count, use 3000 or 6000"); spec.agent.budgetTokens = tokens; spec.agent.turnCap = turnCap; return env; },
    // ---- site setup (coordinates relative to the origin)
    fill(from: V3, to: V3, block: string) { spec.setup.push({ op: "fill", box: box(from, to), block }); return env; },
    setblock(at: V3, block: string) { spec.setup.push({ op: "setblock", at, block }); return env; },
    schematic(name: string, at: V3, rotate: 0 | 1 | 2 | 3 = 0) { spec.setup.push({ op: "schematic", name, at, rotate }); return env; },
    summon(entity: string, at: V3, opts: Omit<Extract<SetupOp, { op: "summon" }>, "op" | "entity" | "at"> = {}) { spec.setup.push({ op: "summon", entity, at, ...opts }); return env; },
    container(at: V3, items: { item: string; count: number }[]) { spec.setup.push({ op: "container", at, items }); return env; },
    clearItems() { spec.setup.push({ op: "clear_items" }); return env; },
    // ---- grading
    combine(mode: "max" | "weighted") { spec.grading.combine = mode; return env; },
    hasItem: (item: string, count = 1, weight = 1) => term({ kind: "has_item", item, count, weight }),
    everHad: (item: string, count = 1, weight = 1) => term({ kind: "ever_had", item, count, weight }),
    everSaw: (block: string, weight = 1) => term({ kind: "ever_saw", block, weight }),
    entitiesIn: (entity: string, from: V3, to: V3, count = 1, weight = 1, filter?: "baby" | "adult" | "named") => term({ kind: "entities_in_region", entity, region: box(from, to), count, weight, filter }),
    bred: (entity: string, delta = 1, weight = 1) => term({ kind: "entity_count_delta", entity, delta, filter: "baby", weight }),
    advancement: (id: string, weight = 1) => term({ kind: "advancement", id: id.includes(":") ? id : `minecraft:${id}`, weight }),
    dimension: (dimension: "overworld" | "nether" | "end", weight = 1) => term({ kind: "dimension", dimension, weight }),
    reached: (from: V3, to: V3, weight = 1) => term({ kind: "reached", region: box(from, to), weight }),
    blockPattern: (schematic: string, at: V3, minMatch = 0.9, weight = 1) => term({ kind: "block_pattern", schematic, at, minMatch, weight }),
    blocksIn: (from: V3, to: V3, block: string, count: number, weight = 1) => term({ kind: "blocks_in_region", region: box(from, to), block, count, weight }),
    simChest: (item: string, chest: V3, target: number, ticks = 12000, opts: { randomTickSpeed?: number; afk?: V3 } = {}, weight = 1) => term({ kind: "sim_chest", item, chest, target, ticks, ...opts, weight }),
    chestDelta: (item: string, chest: V3, target: number, weight = 1) => term({ kind: "chest_delta", item, chest, target, weight }),
    answer: (match: string, mode: "exact" | "regex" | "number" = "exact", weight = 1) => term({ kind: "answer", match, mode, weight }),
    judge: (rubric: string, from: V3, to: V3, references: string[] = [], weight = 1) => term({ kind: "judge", rubric, region: box(from, to), references, samples: 3, weight }),
    // ---- bookkeeping
    knob(name: string, description: string) { (spec.knobs ??= {})[name] = description; return env; },
    parent(id: string) { spec.parent = id; return env; },
    subEnvs(...ids: string[]) { spec.subEnvs = ids; return env; },
    healthMultiplier(on: boolean) { spec.grading.healthMultiplier = on; return env; },
    spec: () => structuredClone(spec),
    validate: () => validateEnv(spec),
  };
  return env;
}

export const AUTHOR_DOC = `Env authoring API. newEnv(id, family, goal) returns a builder; every call returns it, so chain them. Coordinates are [x,y,z] relative to the site origin (world spawn surface by default; y=0 is the first air layer). The agent sees absolute world coordinates (a flat world's first air layer is y=-60), so in the goal describe places by landmarks or marker blocks, never by these relative coordinates.
World:   .world({map: {url}}) starts in a downloaded Java world save (zip URL, 26.1 or older) instead of a generated world
         .world({type: "normal"|"flat"|"void", seed, dimension: "overworld"|"nether"|"end", difficulty: "peaceful"|"easy"|"normal"|"hard", time: "day"|"night"|..., weather, origin: "spawn"|[x,y,z]})
         .gamerule(name, value)   26.1 snake_case names: spawn_mobs, random_tick_speed, advance_weather, ...
Player:  .player({spawn: "origin"|[x,y,z], gamemode, health, food, xpLevels, armor: {head, chest, legs, feet}, effects: [{effect, seconds}]})   .give(item, count)
Agent:   .tools("survival", "design", "web_search", "answer")   .budget(32000, 6000)  (tokens, turn cap: plain numbers)
Setup:   .fill(from, to, block)  .setblock(at, block)  .schematic(name, at, rotate)  (verified library in schematics/)
         .summon(entity, at, {count, baby, name, leashedToPlayer, noAI})  .container(at, [{item, count}]) (setblock a chest/barrel at "at" first)  .clearItems()
Grading: .combine("max"|"weighted")   max = highest satisfied milestone (main goal weight 1); weighted = average of all terms
         .hasItem(item, n, w)  .everHad(item, n, w)  .everSaw(block, w)  .entitiesIn(entity, from, to, n, w, filter?)  .bred(entity, n, w)
         .advancement(id, w)  .dimension(dim, w)  .reached(from, to, w)  .blockPattern(schematic, at, minMatch, w)  .blocksIn(from, to, block, n, w)
         .simChest(item, chest, target, ticks, {randomTickSpeed, afk}, w)  .chestDelta(item, chest, target, w)  .answer(match, "exact"|"regex"|"number", w)
         .judge(rubric, from, to, referenceSchematics, w)   visual judge: renders the region with real textures (and the references) and scores it
Other:   .knob(name, description)  .parent(id)  .subEnvs(...ids)  .validate() → problems  .spec() → JSON
Rules: every requirement in the goal must be checked by a grading term; give partial credit with milestone terms; a do-nothing agent must score 0.
judge() sees only the blocks in its region at the end: use it for how a build looks, never for behaviour ("surveyed first", "reported back").
The agent's API is look/findSeen/entities/goTo/dig/place/craft/smelt/attack/eat/recipeBook (+ webSearch/readPage/answer if enabled): describe goals in terms of the world, not other tools.`;
