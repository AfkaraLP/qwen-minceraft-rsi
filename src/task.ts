// TaskSpec: every env is data. Generated tasks pick reward terms from this fixed library; they never write reward code.
import minecraftData from "minecraft-data";

export const MC_VERSION = "26.1";
export const mcData = minecraftData(MC_VERSION);

export type RewardTerm =
  | { kind: "has_item"; item: string; count: number; weight: number } // in inventory at the end
  | { kind: "ever_had"; item: string; count: number; weight: number } // held at least `count` at any point
  | { kind: "ever_saw"; block: string; weight: number } // the block was in the agent's line of sight at some point
  | { kind: "alive_at_end"; weight: number };

export type TaskSpec = {
  id: string;
  family: string;
  /** What the agent is told. */
  goal: string;
  /** seed: world generation. rngSeed: in-game randomness (default: hash of the task id), shared by all rollouts. */
  world: { seed: string; rngSeed?: number };
  start: {
    inventory: { item: string; count: number }[];
    health: number; // 1..20
    food: number; // 0..20
    time: "day" | "night";
  };
  /** Task reward R = highest weight among satisfied terms. The main goal has weight 1. */
  reward: RewardTerm[];
  /** Difficulty settings the easing step may turn. */
  knobs?: Record<string, unknown>;
  provenance: { source: "handwritten" | "generated"; parent?: string; review?: "pending" | "approved" | "rejected" };
};

/** Seed for in-game randomness: the task's own, or a stable hash of its id. */
export function rngSeedOf(t: TaskSpec): number {
  if (t.world.rngSeed !== undefined) return t.world.rngSeed;
  let h = 0x811c9dc5;
  for (const c of t.id) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h || 1;
}

const isItem = (n: string) => !!mcData.itemsByName[n];
const isBlock = (n: string) => !!mcData.blocksByName[n];

/** Returns a list of problems; empty means the spec is valid. */
export function validateTask(t: any): string[] {
  const e: string[] = [];
  if (!t || typeof t !== "object") return ["not an object"];
  for (const k of ["id", "family", "goal"]) if (typeof t[k] !== "string" || !t[k]) e.push(`${k} missing`);
  if (typeof t.world?.seed !== "string") e.push("world.seed must be a string");
  const s = t.start;
  if (!s) e.push("start missing");
  else {
    if (!Array.isArray(s.inventory)) e.push("start.inventory must be an array");
    else for (const i of s.inventory) {
      if (!isItem(i?.item)) e.push(`unknown start item ${i?.item}`);
      if (!(Number.isInteger(i?.count) && i.count >= 1 && i.count <= 64 * 36)) e.push(`bad count for ${i?.item}`);
    }
    if (!(s.health >= 1 && s.health <= 20)) e.push("start.health must be 1..20");
    if (!(s.food >= 0 && s.food <= 20)) e.push("start.food must be 0..20");
    if (s.time !== "day" && s.time !== "night") e.push("start.time must be day or night");
  }
  if (!Array.isArray(t.reward) || !t.reward.length) e.push("reward must be a non-empty array");
  else {
    for (const r of t.reward) {
      if (!(r?.weight > 0 && r.weight <= 1)) e.push(`reward weight must be in (0, 1]: ${JSON.stringify(r)}`);
      if (r?.kind === "has_item" || r?.kind === "ever_had") {
        if (!isItem(r.item)) e.push(`unknown reward item ${r.item}`);
        if (!(Number.isInteger(r.count) && r.count >= 1)) e.push(`bad reward count for ${r.item}`);
      } else if (r?.kind === "ever_saw") {
        if (!isBlock(r.block)) e.push(`unknown reward block ${r.block}`);
      } else if (r?.kind !== "alive_at_end") e.push(`unknown reward kind ${r?.kind}`);
    }
    if (!t.reward.some((r: any) => r?.weight === 1)) e.push("one reward term (the main goal) must have weight 1");
  }
  // A task the agent starts out having already solved gives no signal.
  if (!e.length) {
    for (const r of t.reward as RewardTerm[]) {
      if ((r.kind === "has_item" || r.kind === "ever_had") && r.weight === 1) {
        const have = t.start.inventory.filter((i: any) => i.item === r.item).reduce((a: number, i: any) => a + i.count, 0);
        if (have >= r.count) e.push(`main goal ${r.item} x${r.count} is already in the start inventory`);
      }
      if (r.kind === "alive_at_end" && r.weight === 1 && t.reward.length === 1) e.push("alive_at_end alone is not a task");
    }
  }
  return e;
}

/** What the env records during an episode, for scoring. */
export type EpisodeLog = {
  finalInventory: Map<string, number>;
  maxHeld: Map<string, number>;
  seenBlocks: Set<string>;
  alive: boolean;
};

export function taskReward(t: TaskSpec, log: EpisodeLog): { R: number; satisfied: RewardTerm[] } {
  const satisfied = t.reward.filter((r) => {
    switch (r.kind) {
      case "has_item": return (log.finalInventory.get(r.item) ?? 0) >= r.count;
      case "ever_had": return (log.maxHeld.get(r.item) ?? 0) >= r.count;
      case "ever_saw": return log.seenBlocks.has(r.block);
      case "alive_at_end": return log.alive;
    }
  });
  return { R: Math.max(0, ...satisfied.map((r) => r.weight)), satisfied };
}

/** Final reward: B · (1 + s/N) with B = R · health/20 and s = shortest tokens among rollouts that scored at least B,
 *  divided by own tokens. B = 0 (failed or dead) stays 0, so short failures earn nothing; a quick partial result
 *  never sets the length bar for better rollouts. No reflexes: self-preservation is learned through health. */
export function groupRewards(rollouts: { R: number; health: number; tokens: number }[], N = 5): number[] {
  const base = rollouts.map((r) => r.R * Math.max(0, Math.min(20, r.health)) / 20);
  return rollouts.map((r, i) => {
    if (base[i] <= 0) return 0;
    const min = Math.min(...rollouts.filter((_, j) => base[j] >= base[i]).map((o) => o.tokens));
    return base[i] * (1 + min / r.tokens / N);
  });
}
