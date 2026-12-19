// The game API the agent's code gets. Only what a player could perceive: blocks along lines of sight from the eye,
// entities in line of sight, the player's own inventory/stats, and a recipe book that unlocks like vanilla's.
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import vec3 from "vec3";
import { mcData } from "./task.ts";

const { goals, Movements } = pf;
const { Vec3 } = vec3;
type V3 = InstanceType<typeof Vec3>;

const SEE_THROUGH = new Set(["water", "glass", "glass_pane", "bubble_column", "short_grass", "tall_grass", "fern",
  "large_fern", "dead_bush", "seagrass", "tall_seagrass", "kelp", "kelp_plant", "vine", "torch", "wall_torch", "snow"]);
const AIR = new Set(["air", "cave_air", "void_air"]);
/** No collision box, but the player sees and targets it by its outline: crops, flowers, saplings, rails, redstone... */
const isThin = (b: any) => !b.shapes?.length && !AIR.has(b.name) && b.name !== "lava" && b.name !== "light" && b.name !== "structure_void";

/** Directions spread evenly over a sphere (Fibonacci lattice). */
function sphereDirs(n: number): V3[] {
  const out: V3[] = [], g = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), t = g * i;
    out.push(new Vec3(Math.cos(t) * r, y, Math.sin(t) * r));
  }
  return out;
}
const DIRS = sphereDirs(3000);
const key = (p: { x: number; y: number; z: number }) => `${p.x},${p.y},${p.z}`;
const round = (v: V3) => ({ x: Math.floor(v.x), y: Math.floor(v.y), z: Math.floor(v.z) });

/** What the env tracks about the agent; the reward reads this, the agent only sees it through the API. */
export class AgentState {
  seen = new Map<string, string>(); // "x,y,z" → block name, only blocks it has had in line of sight
  everSaw = new Set<string>();
  maxHeld = new Map<string, number>();
  everHeld = new Set<string>(); // drives recipe-book unlocks
}

export function inventoryCounts(bot: Bot): Map<string, number> {
  const m = new Map<string, number>();
  for (const it of bot.inventory.items()) m.set(it.name, (m.get(it.name) ?? 0) + it.count);
  return m;
}

export type ApiHooks = {
  /** Sets block states (e.g. "facing=north") on a block the player just placed. Rotation is free: in survival any
   *  facing is reachable by standing in the right spot, so the env sets it instead of simulating head angles. */
  setState?(x: number, y: number, z: number, state: string): Promise<string>;
};

export function makeApi(bot: Bot, st: AgentState, signal: { aborted: boolean }, hooks: ApiHooks = {}) {
  const eye = () => bot.entity.position.offset(0, bot.entity.height * 0.9, 0);
  const check = () => { if (signal.aborted) throw new Error("aborted: time limit for this run_code call"); };

  const trackInventory = () => {
    for (const [name, n] of inventoryCounts(bot)) {
      st.everHeld.add(name);
      if (n > (st.maxHeld.get(name) ?? 0)) st.maxHeld.set(name, n);
    }
  };
  bot.inventory.on("updateSlot", trackInventory);
  trackInventory();

  // Keep remembered blocks current when they change in loaded chunks (the player would notice nearby changes).
  bot.world.on("blockUpdate", (_old: any, nb: any) => {
    const k = key(nb.position);
    if (st.seen.has(k)) st.seen.set(k, nb.name);
  });

  /** Cast rays in all directions (turning your head is free) and remember what they hit. */
  function look(radius = 24) {
    const from = eye();
    const hits = new Map<string, { name: string; pos: { x: number; y: number; z: number } }>();
    for (const d of DIRS) {
      (bot.world as any).raycast(from, d, radius, (block: any, iter: any) => {
        if (!block || AIR.has(block.name)) return false;
        const p = block.position;
        if (SEE_THROUGH.has(block.name) || isThin(block)) {
          hits.set(key(p), { name: block.name, pos: { x: p.x, y: p.y, z: p.z } });
          return false;
        }
        if (block.name === "lava" || (block.shapes?.length && iter.intersect(block.shapes, p))) {
          hits.set(key(p), { name: block.name, pos: { x: p.x, y: p.y, z: p.z } });
          return true;
        }
        return false;
      });
    }
    for (const [k, h] of hits) { st.seen.set(k, h.name); st.everSaw.add(h.name); }
    return hits;
  }

  function visibleEntities(radius = 32) {
    const from = eye(), out: any[] = [];
    for (const e of Object.values(bot.entities)) {
      if (e === bot.entity || !e.position) continue;
      const target = e.position.offset(0, (e.height ?? 1) / 2, 0);
      const dist = target.distanceTo(from);
      if (dist > radius) continue;
      const dir = target.minus(from).normalize();
      const block: any = (bot.world as any).raycast(from, dir, dist);
      if (block && block.position.offset(0.5, 0.5, 0.5).distanceTo(from) < dist - 0.5) continue;
      let name = e.name ?? e.type;
      if (name === "item") { const it = (e as any).getDroppedItem?.(); if (it) name = `item:${it.name}×${it.count}`; }
      out.push({ id: e.id, name, pos: round(e.position), dist: Math.round(dist * 10) / 10 });
    }
    return out.sort((a, b) => a.dist - b.dist);
  }

  function nearestSeen(name: string, maxDist = Infinity) {
    const me = bot.entity.position;
    let best: { x: number; y: number; z: number } | null = null, bd = maxDist;
    for (const [k, n] of st.seen) {
      if (n !== name) continue;
      const [x, y, z] = k.split(",").map(Number);
      const d = me.distanceTo(new Vec3(x + 0.5, y + 0.5, z + 0.5));
      if (d < bd) { bd = d; best = { x, y, z }; }
    }
    return best;
  }

  const itemId = (name: string) => {
    const it = mcData.itemsByName[name];
    if (!it) throw new Error(`unknown item "${name}"`);
    return it.id;
  };

  /** Vanilla unlocks a recipe once the player has held one of its ingredients. */
  function unlockedRecipes(name: string, table: any) {
    const all: any[] = (bot as any).recipesAll(itemId(name), null, table ?? true);
    return all.filter((r) => r.delta.some((d: any) => d.count < 0 && st.everHeld.has(mcData.items[d.id]?.name)));
  }
  const describe = (r: any) => ({
    makes: r.result.count,
    needsTable: !!r.requiresTable,
    ingredients: r.delta.filter((d: any) => d.count < 0).map((d: any) => ({ item: mcData.items[d.id].name, count: -d.count })),
  });

  async function goTo(x: number, y: number, z: number, range = 1, timeoutSec = 60) {
    check();
    const goal = new goals.GoalNear(x, y, z, range);
    const p = bot.pathfinder;
    try {
      await new Promise<void>((ok, fail) => {
        const done = (err?: Error) => {
          clearTimeout(timer); clearInterval(poll);
          bot.removeListener("goal_reached" as any, onReached); bot.removeListener("path_update" as any, onUpdate);
          err ? fail(err) : ok();
        };
        const onReached = () => done();
        const onUpdate = (r: any) => {
          if (r.status === "noPath") done(new Error(`no path to ${x} ${y} ${z}`));
          else if (r.status === "timeout") done(new Error(`path search timed out to ${x} ${y} ${z}`));
        };
        const timer = setTimeout(() => done(new Error(`goTo gave up after ${timeoutSec}s`)), timeoutSec * 1000);
        const poll = setInterval(() => { if (signal.aborted) done(new Error("aborted")); }, 200);
        bot.on("goal_reached" as any, onReached); bot.on("path_update" as any, onUpdate);
        if (goal.isEnd(bot.entity.position.floored() as any)) return done();
        p.setGoal(goal);
      });
    } finally {
      p.setGoal(null);
      bot.clearControlStates();
      look();
    }
    return round(bot.entity.position);
  }

  async function pickupNearby(radius = 5) {
    for (const e of visibleEntities(radius)) {
      if (!e.name.startsWith("item:")) continue;
      await goTo(e.pos.x, e.pos.y, e.pos.z, 0, 8).catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  /** One craft round. mineflayer's predicted clicks drift from the server (leftovers stay in the 2×2 grid, then
   *  "updateSlot:0 did not fire"), so resync before and after, close the inventory to return leftovers, retry once. */
  async function craftRound(recipe: any, table: any) {
    const sync = () => Promise.race([(bot as any)._syncWindow(bot.inventory), new Promise((r) => setTimeout(r, 3000))]).catch(() => {});
    for (let attempt = 0; ; attempt++) {
      await sync();
      try {
        await bot.craft(recipe, 1, table ?? undefined);
        return;
      } catch (e) {
        if (attempt >= 1 || !/did not fire/.test(String(e))) throw e;
      } finally {
        if (!table) { try { bot.closeWindow(bot.inventory as any); } catch {} }
        await sync();
      }
    }
  }

  /** True if a straight line from the eye reaches this block first (the player could look at it right now). */
  function inSight(p: { x: number; y: number; z: number }) {
    const from = eye(), c = new Vec3(p.x + 0.5, p.y + 0.5, p.z + 0.5);
    // Like the default matcher (first collision shape hit), but a thin target (wheat...) counts when the ray reaches its cell.
    const hit: any = (bot.world as any).raycast(from, c.minus(from).normalize(), from.distanceTo(c) + 1, (block: any, iter: any) => {
      const q = block.position;
      if (q.x === p.x && q.y === p.y && q.z === p.z && isThin(block)) return true;
      const i = iter.intersect(block.shapes, q);
      if (i) { block.face = i.face; block.intersect = i.pos; return true; }
      return false;
    });
    if (hit && hit.position.x === p.x && hit.position.y === p.y && hit.position.z === p.z) {
      st.seen.set(key(p), hit.name); st.everSaw.add(hit.name);
      return true;
    }
    return false;
  }

  const within = (p: { x: number; y: number; z: number }, d: number) =>
    eye().distanceTo(new Vec3(p.x + 0.5, p.y + 0.5, p.z + 0.5)) <= d;

  /** Open the container block at x,y,z (chest, barrel, shulker box, hopper, dispenser, …) within reach and in sight. */
  async function openContainerAt(x: number, y: number, z: number) {
    check();
    const p = { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
    const b = bot.blockAt(new Vec3(p.x, p.y, p.z));
    if (!b || b.name === "air") throw new Error(`no block at ${p.x} ${p.y} ${p.z}`);
    if (!within(p, 4.6)) throw new Error(`${b.name} at ${p.x} ${p.y} ${p.z} is out of reach; goTo it first`);
    if (!inSight(p)) throw new Error(`${b.name} at ${p.x} ${p.y} ${p.z} is not in your line of sight`);
    await bot.lookAt(new Vec3(p.x + 0.5, p.y + 0.5, p.z + 0.5));
    try { return await bot.openContainer(b); } catch (e: any) { throw new Error(/neither a block nor an entity/.test(String(e?.message)) ? `${b.name} is not a container` : `cannot open ${b.name}: ${e?.message ?? e}`); }
  }
  const countsOf = (items: any[]) => { const c: Record<string, number> = {}; for (const i of items) c[i.name] = (c[i.name] ?? 0) + i.count; return c; };
  /** Move up to count (default: all) of item between a container and the inventory. */
  async function transfer(x: number, y: number, z: number, item: string, count: number | undefined, dir: "deposit" | "withdraw") {
    const c: any = await openContainerAt(x, y, z);
    try {
      // Count the move from the container's slots: the player inventory copy lags behind the server after window clicks.
      const inBox = () => countsOf(c.containerItems())[item] ?? 0;
      const before = inBox();
      const have = dir === "deposit" ? countsOf(bot.inventory.items())[item] ?? 0 : before;
      if (!have) throw new Error(dir === "deposit" ? `no ${item} in inventory` : `no ${item} in the container`);
      const n = Math.max(1, Math.min(have, Math.floor(count ?? have)));
      try { await c[dir](itemId(item), null, n); }
      catch (e: any) { if (!/full/i.test(String(e?.message ?? e))) throw e; } // moves what fits
      await new Promise((r) => setTimeout(r, 250));
      return { moved: Math.abs(inBox() - before), container: countsOf(c.containerItems()) };
    } finally { c.close(); }
  }

  const api = {
    /** Health, food, position, held item, time of day. */
    status() {
      return {
        health: Math.round(bot.health), food: bot.food, pos: round(bot.entity.position),
        held: bot.heldItem ? `${bot.heldItem.name}×${bot.heldItem.count}` : null,
        air: (bot as any).oxygenLevel ?? 20, // the bubbles a player sees, 0..20
        underwater: !!(bot.entity as any).isInWater && bot.blockAt(bot.entity.position.offset(0, bot.entity.height * 0.9, 0))?.name === "water",
        time: bot.time.timeOfDay < 12500 || bot.time.timeOfDay > 23500 ? "day" : "night",
      };
    },
    /** { itemName: count } */
    inventory() { return Object.fromEntries(inventoryCounts(bot)); },
    /** Look around (all directions, up to `radius` blocks). Returns visible block types with counts and nearest positions. */
    look(radius = 24) {
      check();
      if (!Number.isFinite(radius) || radius < 0) throw new TypeError("look(radius) expects a finite nonnegative number, e.g. look(24)");
      const hits = look(Math.min(radius, 48));
      const me = bot.entity.position, by = new Map<string, { count: number; nearest: any[] }>();
      for (const h of hits.values()) {
        const g = by.get(h.name) ?? { count: 0, nearest: [] };
        g.count++;
        g.nearest.push({ ...h.pos, d: Math.round(me.distanceTo(new Vec3(h.pos.x, h.pos.y, h.pos.z)) * 10) / 10 });
        by.set(h.name, g);
      }
      return Object.fromEntries([...by].map(([n, g]) => [n, { count: g.count, nearest: g.nearest.sort((a, b) => a.d - b.d).slice(0, 3) }]));
    },
    /** Nearest remembered position of a block type you have seen (memory, not a world search). */
    findSeen(name: string) { return nearestSeen(name); },
    /** Mobs, players and dropped items in line of sight. */
    entities(radius = 32) { check(); return visibleEntities(radius); },
    /** Walk to within `range` blocks of a position. */
    goTo,
    /** Break a block in line of sight within reach (~4.5 blocks) with the held item; picks up drops nearby. */
    async dig(x: number, y: number, z: number) {
      check();
      const p = { x, y, z };
      if (!within(p, 4.6)) throw new Error(`${x} ${y} ${z} is out of reach; goTo it first`);
      if (!inSight(p)) {
        // An air cell is never "hit" by the sight ray. Say it is empty only when the ray reaches it unobstructed,
        // so hidden cells still reveal nothing (before, a visible empty cell was reported as "not in your line of sight").
        const a = bot.blockAt(new Vec3(x, y, z));
        if (a && AIR.has(a.name)) {
          const from = eye(), c = new Vec3(x + 0.5, y + 0.5, z + 0.5);
          const hit: any = (bot.world as any).raycast(from, c.minus(from).normalize(), from.distanceTo(c));
          if (!hit) throw new Error(`nothing to dig at ${x} ${y} ${z}: it is ${a.name}`);
        }
        throw new Error(`${x} ${y} ${z} is not in your line of sight (something is in front of it)`);
      }
      const b = bot.blockAt(new Vec3(x, y, z));
      if (!b || AIR.has(b.name)) throw new Error("nothing to dig there");
      if (!bot.canDigBlock(b)) throw new Error(`cannot dig ${b.name}`);
      await bot.dig(b, true);
      st.seen.delete(key(p));
      await new Promise((r) => setTimeout(r, 600)); // the drop entity spawns a few ticks later
      await pickupNearby();
      look(8);
      return b.name;
    },
    /** Place an item from your inventory as a block at x y z (needs a solid neighbour, within reach). */
    async place(item: string, x: number, y: number, z: number, state?: string) {
      check();
      const target = new Vec3(x, y, z);
      if (!within({ x, y, z }, 4.6)) throw new Error("out of reach");
      const it = bot.inventory.items().find((i) => i.name === item);
      if (!it) throw new Error(`no ${item} in inventory`);
      for (const f of [new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]) {
        const ref = bot.blockAt(target.plus(f));
        if (!(ref && ref.boundingBox === "block")) continue;
        await bot.equip(it, "hand");
        if (item.endsWith("_spawn_egg")) {
          // Use the egg on the neighbouring block's face, like a player: the mob appears at the target.
          await bot.activateBlock(ref, f.scaled(-1));
          await new Promise((r) => setTimeout(r, 400));
          look(8);
          return `${item.replace("_spawn_egg", "")} spawned`;
        } else if (item.endsWith("_bucket")) {
          // Empty the bucket against the face of the neighbouring block that touches the target.
          await bot.lookAt(ref.position.offset(0.5, 0.5, 0.5).plus(f.scaled(-0.5)), true);
          bot.activateItem();
          await new Promise((r) => setTimeout(r, 400));
          bot.deactivateItem();
        } else {
          await bot.placeBlock(ref, f.scaled(-1));
          await new Promise((r) => setTimeout(r, 300));
          if (state && hooks.setState) await hooks.setState(x, y, z, state);
        }
        look(8);
        return bot.blockAt(target)?.name;
      }
      throw new Error("no solid block next to that position to place against");
    },
    /** Hold an item (dest: "hand" | "off-hand" | "head" | "torso" | "legs" | "feet"). */
    async equip(item: string, dest = "hand") {
      const it = bot.inventory.items().find((i) => i.name === item);
      if (!it) throw new Error(`no ${item} in inventory`);
      await bot.equip(it, dest as any);
    },
    /** Your recipe book: names of items whose recipes you have unlocked. `{ craftable: true }` = makeable right now. */
    recipeBook(opts: { craftable?: boolean } = {}) {
      const table = nearestSeen("crafting_table", 4.6);
      const tableBlock = table ? bot.blockAt(new Vec3(table.x, table.y, table.z)) : null;
      const out: string[] = [];
      for (const id of Object.keys(mcData.recipes)) {
        const name = mcData.items[Number(id)]?.name;
        if (!name) continue;
        const rs = unlockedRecipes(name, true);
        if (!rs.length) continue;
        if (opts.craftable && !(bot as any).recipesFor(Number(id), null, 1, tableBlock).some((r: any) => rs.some((u) => u === r || JSON.stringify(u.delta) === JSON.stringify(r.delta)))) continue;
        out.push(name);
      }
      return out.sort();
    },
    /** Ingredients for an unlocked recipe. */
    recipe(item: string) {
      const rs = unlockedRecipes(item, true);
      if (!rs.length) return `the recipe for ${item} is not unlocked (or ${item} cannot be crafted)`;
      const seen = new Set<string>(), out: any[] = [];
      for (const r of rs) { const d = describe(r), k = JSON.stringify(d); if (!seen.has(k)) { seen.add(k); out.push(d); } }
      return out.slice(0, 4);
    },
    /** Craft `count` times. 3×3 recipes need a crafting table within reach. */
    async craft(item: string, count = 1) {
      check();
      const t = nearestSeen("crafting_table", 4.6);
      const table = t ? bot.blockAt(new Vec3(t.x, t.y, t.z)) : null;
      let made = 0;
      for (let i = 0; i < count; i++) {
        check();
        const unlocked = unlockedRecipes(item, table ?? false);
        if (!unlocked.length) throw new Error(`no unlocked recipe for ${item}`);
        const ok = (bot as any).recipesFor(itemId(item), null, 1, table).find((r: any) =>
          unlocked.some((u) => JSON.stringify(u.delta) === JSON.stringify(r.delta)));
        if (!ok) {
          if (made) break;
          const needsTable = unlocked.every((r) => r.requiresTable);
          throw new Error(needsTable && !table ? `${item} needs a crafting table within reach` : `missing ingredients for ${item}`);
        }
        await craftRound(ok, table);
        made++;
      }
      return { crafted: made, have: inventoryCounts(bot).get(item) ?? 0 };
    },
    /** Smelt `count` of `input` in a furnace within reach, using `fuel`. Waits for the result. */
    async smelt(input: string, fuel: string, count = 1) {
      check();
      const f = nearestSeen("furnace", 4.6);
      if (!f) throw new Error("no furnace within reach");
      const furnace = await bot.openFurnace(bot.blockAt(new Vec3(f.x, f.y, f.z))!);
      try {
        const fuelItem = bot.inventory.items().find((i) => i.name === fuel);
        if (fuelItem && !furnace.fuelItem()) await furnace.putFuel(fuelItem.type, null, Math.min(fuelItem.count, Math.ceil(count / 8) + 1));
        await furnace.putInput(itemId(input), null, count);
        const deadline = Date.now() + count * 11_000 + 5_000;
        while (Date.now() < deadline) {
          check();
          if ((furnace.outputItem()?.count ?? 0) >= count) break;
          if (!furnace.fuelItem() && furnace.fuel <= 0 && (furnace.inputItem()?.count ?? 0) > 0) break;
          await new Promise((r) => setTimeout(r, 500));
        }
        const out = furnace.outputItem();
        if (out) await furnace.takeOutput();
        if (furnace.inputItem()) await furnace.takeInput().catch(() => {});
        return { got: out ? `${out.name}×${out.count}` : "nothing" };
      } finally { furnace.close(); }
    },
    /** Hit a visible entity within reach. */
    async attack(id: number) {
      check();
      const e = bot.entities[id];
      if (!e || !visibleEntities(5).some((v) => v.id === id)) throw new Error("entity not visible or not within reach");
      await bot.lookAt(e.position.offset(0, (e.height ?? 1) * 0.8, 0));
      bot.attack(e);
      await new Promise((r) => setTimeout(r, 600));
    },
    async eat(item: string) {
      const it = bot.inventory.items().find((i) => i.name === item);
      if (!it) throw new Error(`no ${item} in inventory`);
      await bot.equip(it, "hand");
      await bot.consume();
      return { food: bot.food };
    },
    async wait(seconds: number) {
      await new Promise((r) => setTimeout(r, Math.min(seconds, 30) * 1000));
    },
    /** Contents of a container block (chest, barrel, shulker box, hopper, …) within reach: {item: count}. */
    async containerItems(x: number, y: number, z: number) {
      const c: any = await openContainerAt(x, y, z);
      try { return countsOf(c.containerItems()); } finally { c.close(); }
    },
    /** Put count (default: all) of item from your inventory into the container at x,y,z. */
    async deposit(x: number, y: number, z: number, item: string, count?: number) { return transfer(x, y, z, item, count, "deposit"); },
    /** Take count (default: all) of item out of the container at x,y,z. */
    async withdraw(x: number, y: number, z: number, item: string, count?: number) { return transfer(x, y, z, item, count, "withdraw"); },

    // ---- raw player actions (same reach and line-of-sight limits as a player)
    /** Right click: an entity id (feed/breed with the held item, milk, lead, shear), a block {x,y,z} (doors, levers,
     *  buttons, chests, hoe on dirt), or nothing (use the held item: eat, throw, bow, bucket at what you face). */
    async rightClick(target?: number | { x: number; y: number; z: number }, holdMs = 0) {
      check();
      if (typeof target === "number") {
        const e = bot.entities[target];
        if (!e || !visibleEntities(4.5).some((v) => v.id === target)) throw new Error("entity not visible or not within reach (4.5 blocks)");
        await bot.lookAt(e.position.offset(0, (e.height ?? 1) * 0.6, 0));
        await bot.activateEntity(e);
      } else if (target) {
        const p = { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) };
        if (!within(p, 4.6)) throw new Error("block out of reach");
        if (!inSight(p)) throw new Error("block not in your line of sight");
        await bot.activateBlock(bot.blockAt(new Vec3(p.x, p.y, p.z))!);
      } else {
        bot.activateItem();
        await new Promise((r) => setTimeout(r, Math.max(50, Math.min(holdMs, 5000))));
        bot.deactivateItem();
      }
      await new Promise((r) => setTimeout(r, 250));
      look(8);
      return { held: bot.heldItem ? `${bot.heldItem.name}×${bot.heldItem.count}` : null };
    },
    /** Left click: an entity id (hit it), a block {x,y,z} (break it, like dig), or nothing (swing). */
    async leftClick(target?: number | { x: number; y: number; z: number }) {
      check();
      if (typeof target === "number") return api.attack(target);
      if (target) return api.dig(Math.floor(target.x), Math.floor(target.y), Math.floor(target.z));
      bot.swingArm("right");
    },
    /** Turn your head to look at a point. */
    async lookAt(x: number, y: number, z: number) { await bot.lookAt(new Vec3(x, y, z)); look(8); },
    /** Select hotbar slot 0-8. */
    hotbar(slot: number) { if (!(slot >= 0 && slot <= 8)) throw new Error("slot 0-8"); bot.setQuickBarSlot(slot); return { held: bot.heldItem?.name ?? null }; },
    /** Hold movement keys for ms (max 5000): {forward, back, left, right, jump, sneak, sprint}. */
    async move(controls: Partial<Record<"forward" | "back" | "left" | "right" | "jump" | "sneak" | "sprint", boolean>>, ms: number) {
      check();
      for (const [k, v] of Object.entries(controls)) bot.setControlState(k as any, !!v);
      await new Promise((r) => setTimeout(r, Math.max(50, Math.min(ms, 5000))));
      bot.clearControlStates();
      look(8);
      return round(bot.entity.position);
    },
  };
  return api;
}

export const API_DOC = `Game API (all functions are globals; await the async ones). Positions are block coordinates.
status() → {health, food, pos, held, air (0..20, drowning at 0), underwater, time}
inventory() → {itemName: count}
look(radius=24) → visible block types: {name: {count, nearest:[{x,y,z,d}]}}. Turning is free; you only see surfaces in line of sight.
findSeen(name) → nearest remembered {x,y,z} of a block type you have seen, or null
entities(radius=32) → [{id, name, pos, dist}] mobs/players/dropped items in line of sight
await goTo(x, y, z, range=1, timeoutSec=60) → walks there (may dig/bridge on the way)
await dig(x, y, z) → breaks a block in your line of sight within reach with the held item, picks up drops
await place(item, x, y, z, state?) → places a block from inventory within reach, against a solid neighbour; state like "facing=north" sets rotation; buckets pour; spawn eggs spawn the mob there
await equip(item, dest="hand")
recipeBook({craftable}) → item names whose recipes you unlocked (unlock = you held an ingredient)
recipe(item) → [{makes, needsTable, ingredients:[{item,count}]}] for an unlocked recipe
await craft(item, count=1) → crafts; 3×3 recipes need a crafting table within reach
await smelt(input, fuel, count=1) → uses a furnace within reach
await containerItems(x, y, z) → {item: count} inside a chest/barrel/shulker box/hopper within reach
await deposit(x, y, z, item, count=all) / await withdraw(x, y, z, item, count=all) → move items into / out of that container; returns {moved, container}
await attack(entityId), await eat(item), await wait(seconds)
Raw actions: await rightClick(entityId | {x,y,z} | nothing, holdMs) → use the held item on a mob (feed/breed, milk, lead, shear), a block (doors, levers, buttons, chests, hoe), or in the air (eat, throw, bow, bucket)
             await leftClick(entityId | {x,y,z} | nothing) → hit, break, or swing   await lookAt(x,y,z)   hotbar(slot 0-8)   await move({forward, back, left, right, jump, sneak, sprint}, ms)
Use console.log to see results; only printed output comes back to you.`;
