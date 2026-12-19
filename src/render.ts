// Isometric renders of builds with the real 26.1 block textures (assets/26.1/block, from scripts/fetch-textures.sh).
// Two views side by side (from the south-east and the north-west). Used for the visual judge and review pages.
// Blocks are drawn as full cubes with per-face textures; partial blocks (slabs, stairs, fences) use their material.
import { readFileSync, existsSync } from "node:fs";
import { PNG } from "pngjs";

const TEX = "assets/26.1/block";
type Tex = { w: number; h: number; d: Buffer } | null;
const cache = new Map<string, Tex>();

function loadTex(file: string): Tex {
  if (cache.has(file)) return cache.get(file)!;
  let t: Tex = null;
  const p = `${TEX}/${file}.png`;
  if (existsSync(p)) {
    const png = PNG.sync.read(readFileSync(p));
    t = { w: png.width, h: Math.min(png.height, png.width), d: png.data }; // animated strips: first frame
  }
  cache.set(file, t);
  return t;
}

const WOOD = /^(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)_/;
/** The block whose texture a shaped block uses (oak_stairs → oak_planks, stone_brick_slab → stone_bricks). */
function material(name: string): string {
  const m = name.match(/^(.*?)_(stairs|slab|fence_gate|fence|pressure_plate|button|wall)$/);
  if (!m) return name;
  if (WOOD.test(name)) return `${m[1]}_planks`;
  const base = m[1];
  if (existsSync(`${TEX}/${base}s.png`)) return `${base}s`; // stone_brick → stone_bricks
  return base;
}

const TINT: [RegExp, [number, number, number]][] = [
  [/^grass_block_top$|^short_grass$|^tall_grass|^fern$|^large_fern|^vine$|^sugar_cane$|^lily_pad$/, [124, 189, 107]],
  [/leaves$/, [89, 174, 48]],
  [/^water_still$|^water_flow$/, [63, 118, 228]],
];
const tintOf = (file: string) => TINT.find(([re]) => re.test(file))?.[1];

/** Candidate texture files for a block face, most specific first. */
function texFiles(name: string, face: "top" | "side"): string[] {
  const n = material(name);
  const special: Record<string, { top: string[]; side: string[] }> = {
    grass_block: { top: ["grass_block_top"], side: ["grass_block_side"] },
    water: { top: ["water_still"], side: ["water_still"] },
    lava: { top: ["lava_still"], side: ["lava_still"] },
    hopper: { top: ["hopper_top"], side: ["hopper_outside"] },
    chest: { top: ["oak_planks"], side: ["oak_planks"] }, trapped_chest: { top: ["oak_planks"], side: ["oak_planks"] },
    barrel: { top: ["barrel_top"], side: ["barrel_side"] },
    furnace: { top: ["furnace_top"], side: ["furnace_front"] },
    crafting_table: { top: ["crafting_table_top"], side: ["crafting_table_front"] },
    farmland: { top: ["farmland_moist", "farmland"], side: ["dirt"] },
    dirt_path: { top: ["dirt_path_top"], side: ["dirt_path_side"] },
    snow: { top: ["snow"], side: ["snow"] },
    wheat: { top: ["wheat_stage7"], side: ["wheat_stage7"] },
    bookshelf: { top: ["oak_planks"], side: ["bookshelf"] },
  };
  const door = n.match(/^(.*_door)$/);
  if (special[n]) return special[n][face];
  if (door) return [`${door[1]}_bottom`];
  if (face === "top") return [`${n}_top`, n, `${n}_side`];
  return [`${n}_side`, n, `${n}_front`, `${n}_top`];
}

function textureFor(name: string, face: "top" | "side"): { t: NonNullable<Tex>; tint?: [number, number, number] } | null {
  for (const f of texFiles(name, face)) { const t = loadTex(f); if (t) return { t, tint: tintOf(f) }; }
  return null;
}

export type Cell = [number, number, number, string]; // x, y, z, block name (states ignored)

/** PNG of the cells (any coordinates; normalised to their bounding box). */
export function renderIso(cells: Cell[], opts: { maxWidth?: number; background?: [number, number, number]; views?: 1 | 2 } = {}): Buffer {
  const views = opts.views ?? 2;
  const list = cells.filter((c) => !/^(air|cave_air|void_air|light|barrier)$/.test(c[3]));
  if (!list.length) { const png = new PNG({ width: 64, height: 64 }); png.data.fill(230); return PNG.sync.write(png); }
  const min = [0, 1, 2].map((k) => Math.min(...list.map((c) => c[k] as number)));
  const max = [0, 1, 2].map((k) => Math.max(...list.map((c) => c[k] as number)));
  const [W, H, L] = [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1];
  const norm = list.map(([x, y, z, n]) => [x - min[0], y - min[1], z - min[2], n] as Cell);
  const pad = views === 1 ? 4 : 16;
  const s = Math.max(4, Math.min(28, Math.floor(((opts.maxWidth ?? 1400) / views - 2 * pad) / Math.max(1, W + L))));
  const vw = (W + L) * s + 2 * pad, vh = Math.ceil(((W + L) * s) / 2 + H * s) + 2 * pad;
  const png = new PNG({ width: views === 1 ? vw : vw * 2 + 12, height: vh });
  const d = png.data, bg = opts.background ?? [222, 228, 236];
  for (let i = 0; i < d.length; i += 4) { d[i] = bg[0]; d[i + 1] = bg[1]; d[i + 2] = bg[2]; d[i + 3] = 255; }
  const occ = new Set(norm.map((c) => `${c[0]},${c[1]},${c[2]}`));
  const solidish = (n: string) => !/glass|leaves|torch|flower|sapling|grass$|fern|rail|button|lever|sign|banner|carpet|pressure_plate|ladder|vine|bars|pane|fence|door|trapdoor|slab|stairs|wheat|carrots|potatoes|water|lava|cactus|sugar_cane|hopper|chest/.test(n);
  const solidSet = new Set(norm.filter((c) => solidish(c[3])).map((c) => `${c[0]},${c[1]},${c[2]}`));

  for (const view of views === 1 ? [0] : [0, 1]) {
    const x0 = view * (vw + 12), ox = x0 + pad + L * s, oy = pad + H * s;
    const P = (X: number, Y: number, Z: number): [number, number] => [ox + (X - Z) * s, oy + ((X + Z) * s) / 2 - Y * s];
    /** Fill the parallelogram A + u·U + v·V (u, v in [0, 1]) with texture pixels. */
    const face = (A: [number, number], B: [number, number], C: [number, number], name: string, kind: "top" | "side", shade: number) => {
      const U = [B[0] - A[0], B[1] - A[1]], V = [C[0] - A[0], C[1] - A[1]];
      const det = U[0] * V[1] - U[1] * V[0];
      if (Math.abs(det) < 1e-6) return;
      const tx = textureFor(name, kind);
      const xs = [A[0], B[0], C[0], B[0] + V[0]], ys = [A[1], B[1], C[1], B[1] + V[1]];
      const px0 = Math.max(x0, Math.floor(Math.min(...xs))), px1 = Math.min(x0 + vw - 1, Math.ceil(Math.max(...xs)));
      const py0 = Math.max(0, Math.floor(Math.min(...ys))), py1 = Math.min(vh - 1, Math.ceil(Math.max(...ys)));
      for (let py = py0; py <= py1; py++) for (let px = px0; px <= px1; px++) {
        const qx = px + 0.5 - A[0], qy = py + 0.5 - A[1];
        const u = (qx * V[1] - qy * V[0]) / det, v = (U[0] * qy - U[1] * qx) / det;
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
        let r = 150, g = 140, b = 130;
        if (tx) {
          const t = tx.t, ti = (Math.floor(v * t.h) * t.w + Math.floor(u * t.w)) * 4;
          if (t.d[ti + 3] < 100) continue; // transparent texel (glass, plants)
          r = t.d[ti]; g = t.d[ti + 1]; b = t.d[ti + 2];
          if (tx.tint) { r = (r * tx.tint[0]) / 255; g = (g * tx.tint[1]) / 255; b = (b * tx.tint[2]) / 255; }
        }
        const o = (py * png.width + px) * 4;
        d[o] = Math.min(255, r * shade); d[o + 1] = Math.min(255, g * shade); d[o + 2] = Math.min(255, b * shade);
      }
    };
    // view 1 looks from the north-west: mirror both horizontal axes
    const blocks = norm.map(([x, y, z, n]) => (view ? [W - 1 - x, y, L - 1 - z, n] : [x, y, z, n]) as Cell)
      .sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
    const hidden = (x: number, y: number, z: number) => solidSet.has(view ? `${W - 1 - x},${y},${L - 1 - z}` : `${x},${y},${z}`);
    for (const [x, y, z, n] of blocks) {
      if (!hidden(x, y + 1, z)) face(P(x, y + 1, z), P(x + 1, y + 1, z), P(x, y + 1, z + 1), n, "top", 1.0);
      if (!hidden(x + 1, y, z)) face(P(x + 1, y + 1, z), P(x + 1, y + 1, z + 1), P(x + 1, y, z), n, "side", 0.8);
      if (!hidden(x, y, z + 1)) face(P(x, y + 1, z + 1), P(x + 1, y + 1, z + 1), P(x, y, z + 1), n, "side", 0.62);
    }
    void occ;
  }
  return PNG.sync.write(png);
}
