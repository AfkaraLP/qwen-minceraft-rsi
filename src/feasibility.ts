// Can the goal items be obtained at all from the start inventory, under vanilla rules? Also gives a depth
// (number of tech steps) usable as a difficulty estimate. Overworld survival only; a coarse model, not a planner.
import { mcData } from "./task.ts";

const WOODS = ["oak", "birch", "spruce", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "pale_oak"];
const PICK_TIER: Record<string, number> = { wooden_pickaxe: 1, golden_pickaxe: 1, stone_pickaxe: 2, iron_pickaxe: 3, diamond_pickaxe: 4, netherite_pickaxe: 4 };

/** Items gatherable in the overworld, by the pickaxe tier they need (0 = hands / any tool). */
const GATHER: [number, string[]][] = [
  [0, [...WOODS.map((w) => `${w}_log`), "dirt", "sand", "red_sand", "gravel", "flint", "clay_ball", "sugar_cane", "wheat_seeds",
    "apple", "snowball", "kelp", "cactus", "pumpkin", "melon_slice", "bamboo", "dandelion", "poppy", "vine", "sweet_berries",
    // mob drops reachable by fighting with hands or anything better
    "string", "bone", "rotten_flesh", "gunpowder", "arrow", "spider_eye", "ender_pearl", "leather", "beef", "porkchop",
    "chicken", "mutton", "feather", "white_wool", "egg", "ink_sac", "slime_ball", ...WOODS.map((w) => `${w}_sapling`)]],
  [1, ["cobblestone", "cobbled_deepslate", "coal", "andesite", "diorite", "granite", "tuff", "calcite", "dripstone_block", "pointed_dripstone", "sandstone"]],
  [2, ["raw_iron", "raw_copper", "lapis_lazuli"]],
  [3, ["diamond", "redstone", "raw_gold", "emerald"]],
  [4, ["obsidian", "crying_obsidian"]],
];

const SMELT: Record<string, string> = {
  raw_iron: "iron_ingot", raw_gold: "gold_ingot", raw_copper: "copper_ingot", sand: "glass", red_sand: "glass",
  cobblestone: "stone", clay_ball: "brick", beef: "cooked_beef", porkchop: "cooked_porkchop", chicken: "cooked_chicken",
  mutton: "cooked_mutton", cactus: "green_dye", kelp: "dried_kelp", stone: "smooth_stone", cobbled_deepslate: "deepslate",
  ...Object.fromEntries(WOODS.map((w) => [`${w}_log`, "charcoal"])),
};
const FUELS = ["coal", "charcoal", ...WOODS.map((w) => `${w}_planks`), ...WOODS.map((w) => `${w}_log`)];

type Recipe = { out: string; ins: string[]; table: boolean };
const RECIPES: Recipe[] = [];
for (const [outId, list] of Object.entries(mcData.recipes as Record<string, any[]>)) {
  const out = mcData.items[Number(outId)]?.name;
  if (!out) continue;
  for (const r of list) {
    const ids: number[] = r.inShape ? r.inShape.flat().filter((x: any) => x != null) : (r.ingredients ?? []).filter((x: any) => x != null);
    const ins = [...new Set(ids.map((i) => mcData.items[i]?.name).filter(Boolean))] as string[];
    const table = r.inShape ? r.inShape.length > 2 || r.inShape.some((row: any[]) => row.length > 2) : ids.length > 4;
    RECIPES.push({ out, ins, table });
  }
}

/** Returns, for every obtainable item, the tech depth at which it first becomes obtainable. */
export function reachable(startItems: string[]): Map<string, number> {
  const have = new Map<string, number>(startItems.map((n) => [n, 0]));
  for (let depth = 1; depth < 40; depth++) {
    const add: string[] = [];
    const tier = Math.max(0, ...[...have.keys()].map((n) => PICK_TIER[n] ?? 0));
    for (const [t, items] of GATHER) if (t <= tier) for (const n of items) if (!have.has(n)) add.push(n);
    const table = have.has("crafting_table");
    for (const r of RECIPES) if (!have.has(r.out) && (!r.table || table) && r.ins.every((i) => have.has(i))) add.push(r.out);
    if (have.has("furnace") && FUELS.some((f) => have.has(f)))
      for (const [i, o] of Object.entries(SMELT)) if (have.has(i) && !have.has(o)) add.push(o);
    const fresh = add.filter((n) => !have.has(n));
    if (!fresh.length) break;
    for (const n of fresh) have.set(n, depth);
  }
  return have;
}

/** Problems with a task's item terms; empty = every item term is obtainable. */
export function feasibilityProblems(task: { start: { inventory: { item: string }[] }; reward: any[] }): { problems: string[]; depth: number } {
  const r = reachable(task.start.inventory.map((i) => i.item));
  const problems: string[] = [];
  let depth = 0;
  for (const t of task.reward) {
    if (t.kind !== "has_item" && t.kind !== "ever_had") continue;
    const d = r.get(t.item);
    if (d === undefined) problems.push(`${t.item} is not obtainable from this start (by the coarse tech model)`);
    else if (t.weight === 1) depth = Math.max(depth, d);
  }
  return { problems, depth };
}
