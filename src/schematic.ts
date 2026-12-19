// Schematic search and import (copied from minecraft-harness/src/schematic.ts, reading parts only).
// Reads .litematic, Sponge .schem v2/v3, structure .nbt, .mcstructure (minecraft-block-reader) and MCEdit .schematic
// (prismarine-schematic). GrabCraft models are JSON with pre-1.13 ids, mapped through minecraft-data's legacy table.
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import { read as readStructure } from 'minecraft-block-reader'
const require = createRequire(import.meta.url)
const ps = require('prismarine-schematic') as { Schematic: any }
const legacy = require('minecraft-data/minecraft-data/data/pc/common/legacy.json') as { blocks: Record<string, string> }

export interface Blueprint {
  size: [number, number, number] // x (east), y (up), z (south)
  palette: string[]               // block-state strings without "minecraft:", no air
  blocks: [number, number, number, number][] // x, y, z, palette index
}
export interface SchematicMeta { name: string, description: string, source: string, created: string, size: [number, number, number], blocks: number }

export const LIMITS = { dim: 128, blocks: 100000 }
const AIR = /^(minecraft:)?(air|cave_air|void_air|structure_void)$/

// ------------------------------------------------------------------ block states
export function parseState (s: string): { name: string, props: Record<string, string> } {
  s = s.trim().replace(/^minecraft:/, '')
  const i = s.indexOf('[')
  if (i < 0) return { name: s, props: {} }
  const props: Record<string, string> = {}
  for (const kv of s.slice(i + 1, s.lastIndexOf(']')).split(',')) {
    const [k, v] = kv.split('=').map(t => t?.trim())
    if (k && v !== undefined) props[k] = v
  }
  return { name: s.slice(0, i), props }
}
export function stateString (name: string, props: Record<string, unknown> = {}): string {
  const keys = Object.keys(props).sort()
  return keys.length ? `${name}[${keys.map(k => `${k}=${String(props[k])}`).join(',')}]` : name
}

const H4 = ['north', 'east', 'south', 'west']
/** Rotate a block state clockwise (seen from above) by 90° steps. */
export function rotateState (state: string, turns: number): string {
  turns = ((turns % 4) + 4) % 4
  if (!turns) return state
  const { name, props } = parseState(state)
  const out: Record<string, string> = { ...props }
  if (H4.includes(props.facing)) out.facing = H4[(H4.indexOf(props.facing) + turns) % 4]
  if (props.axis === 'x' || props.axis === 'z') out.axis = turns % 2 ? (props.axis === 'x' ? 'z' : 'x') : props.axis
  if (props.rotation !== undefined && /^\d+$/.test(props.rotation)) out.rotation = String((Number(props.rotation) + 4 * turns) % 16)
  for (const d of H4) if (props[d] !== undefined) out[H4[(H4.indexOf(d) + turns) % 4]] = props[d] // fences, panes, walls
  return stateString(name, out)
}

// ------------------------------------------------------------------ blueprint helpers
export function fromCells (cells: Iterable<[number, number, number, string]>): Blueprint {
  const list = [...cells].filter(c => c[3] && !AIR.test(c[3]))
  if (!list.length) return { size: [0, 0, 0], palette: [], blocks: [] }
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity]
  for (const c of list) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], c[k] as number); max[k] = Math.max(max[k], c[k] as number) }
  const palette: string[] = []; const idx = new Map<string, number>()
  const blocks = list.map(([x, y, z, s]): [number, number, number, number] => {
    s = s.replace(/^minecraft:/, '')
    let i = idx.get(s); if (i === undefined) { i = palette.length; palette.push(s); idx.set(s, i) }
    return [x - min[0], y - min[1], z - min[2], i]
  })
  return { size: [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1], palette, blocks }
}

export function rotateBlueprint (bp: Blueprint, turns: number): Blueprint {
  turns = ((turns % 4) + 4) % 4
  if (!turns) return bp
  const [W, , L] = bp.size
  const rot = (x: number, z: number): [number, number] => turns === 1 ? [L - 1 - z, x] : turns === 2 ? [W - 1 - x, L - 1 - z] : [z, W - 1 - x]
  return fromCells(bp.blocks.map(([x, y, z, p]) => { const [nx, nz] = rot(x, z); return [nx, y, nz, rotateState(bp.palette[p], turns)] }))
}

export function checkLimits (bp: Blueprint) {
  if (bp.size.some(d => d > LIMITS.dim)) throw new Error(`too big: ${bp.size.join('x')} (max ${LIMITS.dim} per side)`)
  if (bp.blocks.length > LIMITS.blocks) throw new Error(`too many blocks: ${bp.blocks.length} (max ${LIMITS.blocks})`)
}

/** Block counts by state name (properties dropped). */
export function blockCounts (bp: Blueprint): Record<string, number> {
  const n: Record<string, number> = {}
  for (const b of bp.blocks) { const k = parseState(bp.palette[b[3]]).name; n[k] = (n[k] || 0) + 1 }
  return Object.fromEntries(Object.entries(n).sort((a, b) => b[1] - a[1]))
}

// Which item places a block (survival). null = not placeable / placed with another block (door tops, bed heads).
const ITEM_OF: Record<string, string> = {
  wall_torch: 'torch', redstone_wire: 'redstone', tripwire: 'string', water: 'water_bucket', lava: 'lava_bucket',
  carrots: 'carrot', potatoes: 'potato', beetroots: 'beetroot_seeds', wheat: 'wheat_seeds', cocoa: 'cocoa_beans',
  melon_stem: 'melon_seeds', attached_melon_stem: 'melon_seeds', pumpkin_stem: 'pumpkin_seeds', attached_pumpkin_stem: 'pumpkin_seeds',
  sweet_berry_bush: 'sweet_berries', bamboo_sapling: 'bamboo', kelp_plant: 'kelp', cave_vines: 'glow_berries', cave_vines_plant: 'glow_berries',
  twisting_vines_plant: 'twisting_vines', weeping_vines_plant: 'weeping_vines', tall_seagrass: 'seagrass', farmland: 'dirt', dirt_path: 'dirt',
  big_dripleaf_stem: 'big_dripleaf', powder_snow: 'powder_snow_bucket', bubble_column: '', fire: '', soul_fire: '', piston_head: '',
  moving_piston: '', nether_portal: '', end_portal: '', end_gateway: '', frosted_ice: '', light: '', barrier: ''
}
export function itemFor (state: string, items: Record<string, unknown>): { item: string, n: number } | null {
  const { name, props } = parseState(state)
  if (AIR.test(name)) return null
  if (props.half === 'upper' && !/stairs|trapdoor/.test(name)) return null // doors, tall plants: the lower half places both
  if (props.part === 'head') return null // beds: the foot places both
  if (/^potted_/.test(name)) return { item: 'flower_pot', n: 1 }
  let item = name in ITEM_OF ? ITEM_OF[name] : name.includes('_wall_') ? name.replace('_wall_', '_') : name
  if (!item) return null
  if (!(item in items) && name in items) item = name
  const n = props.type === 'double' ? 2 : Number(props.candles || props.pickles || props.eggs || props.layers || 1)
  return { item, n }
}

/** Items needed to build it (and blocks that can't be placed by a player). */
export function materials (bp: Blueprint, items: Record<string, unknown>): { need: Record<string, number>, unplaceable: Record<string, number> } {
  const need: Record<string, number> = {}; const unplaceable: Record<string, number> = {}
  for (const b of bp.blocks) {
    const s = bp.palette[b[3]]
    const it = itemFor(s, items)
    if (!it) continue
    if (!(it.item in items)) { const k = parseState(s).name; unplaceable[k] = (unplaceable[k] || 0) + 1; continue }
    need[it.item] = (need[it.item] || 0) + it.n
  }
  return { need: Object.fromEntries(Object.entries(need).sort((a, b) => b[1] - a[1])), unplaceable }
}

// ------------------------------------------------------------------ reading
async function fromStructureBytes (buf: Uint8Array): Promise<Blueprint> {
  const r = await readStructure(buf) as any
  if (!r?.palette || !r.blocks) throw new Error('not a structure file (this reads .schem, .litematic, .nbt, .mcstructure)')
  const pal: string[] = r.palette.map((p: any) => stateString(String(p.id).replace(/^minecraft:/, ''), p.properties || {}))
  const cells: [number, number, number, string][] = []
  const raw: Int32Array | undefined = r.raw
  if (raw) for (let i = 0; i < raw.length; i += 4) cells.push([raw[i + 1], raw[i + 2], raw[i + 3], pal[raw[i]]])
  else for (const b of r.blocks) cells.push([b.pos[0], b.pos[1], b.pos[2], pal[b.state]])
  return fromCells(cells)
}

async function fromMcedit (buf: Buffer, version: string): Promise<Blueprint> {
  const s = await ps.Schematic.read(buf, version)
  const cells: [number, number, number, string][] = []
  const start = s.start(); const end = s.end()
  for (let y = start.y; y <= end.y; y++) for (let z = start.z; z <= end.z; z++) for (let x = start.x; x <= end.x; x++) {
    const b = s.getBlock(new Vec3(x, y, z))
    if (b && !AIR.test(b.name)) cells.push([x, y, z, stateString(b.name, b.getProperties())])
  }
  return fromCells(cells)
}

/** Any schematic file's bytes → blueprint. */
export async function readBytes (buf: Buffer, fileName: string, version: string): Promise<Blueprint> {
  if (/\.schematic$/i.test(fileName)) return fromMcedit(buf, version)
  try { return await fromStructureBytes(new Uint8Array(buf)) } catch (e) {
    try { return await fromMcedit(buf, version) } catch { throw e } // unknown extension: maybe an MCEdit file after all
  }
}

const UA = 'minecraft-env/0.1 (schematic import)'
async function get (url: string, accept = '*/*'): Promise<Response> {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept }, redirect: 'follow', signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return res
}

// GrabCraft: each block carries its pre-1.13 "id_data" in the texture file name.
function fromGrabcraftJson (j: any): Blueprint {
  const cells: [number, number, number, string][] = []
  const unknown = new Set<string>()
  for (const ys of Object.values<any>(j)) for (const xs of Object.values<any>(ys)) for (const b of Object.values<any>(xs)) {
    const m = String(b.texture || b.file || '').match(/(\d+)_(\d+)\.png/)
    const full = m && (legacy.blocks[`${m[1]}:${m[2]}`] || legacy.blocks[`${m[1]}:0`])
    if (!full) { unknown.add(String(b.name)); continue }
    cells.push([Number(b.x), Number(b.y), Number(b.z), full.replace(/^minecraft:/, '')])
  }
  const bp = fromCells(cells)
  if (unknown.size) (bp as any).warnings = [`skipped unknown GrabCraft blocks: ${[...unknown].slice(0, 10).join(', ')}`]
  return bp
}

/** Import from a URL: a GrabCraft model page, or a direct link to a schematic file. */
export async function importUrl (url: string, version: string): Promise<Blueprint & { source: string, warnings?: string[] }> {
  if (/grabcraft\.com\/minecraft\//.test(url)) {
    const html = await (await get(url.replace(/#.*$/, ''), 'text/html')).text()
    const m = html.match(/https:\/\/assets\.grabcraft\.com\/files\/products\/3dmodel\/\d+\.json/)
    if (!m) throw new Error('no 3D model data found on that GrabCraft page')
    const bp = fromGrabcraftJson(await (await get(m[0], 'application/json')).json())
    return { ...bp, source: url }
  }
  const res = await get(url)
  const type = res.headers.get('content-type') || ''
  if (/text\/html/.test(type)) throw new Error(`${url} is a web page, not a schematic file; find the direct download link (fetch_url the page and look for .schem/.litematic/.schematic/.nbt links)`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > 20e6) throw new Error('file too large')
  const name = decodeURIComponent(new URL(res.url || url).pathname.split('/').pop() || '')
  return { ...await readBytes(buf, name, version), source: url }
}

export interface SearchHit { title: string, url: string, blocks: number | null, description: string, thumbnail: string }
/** Search GrabCraft (its models import directly). */
export async function searchGrabcraft (query: string, n = 12): Promise<SearchHit[]> {
  const html = await (await get(`https://www.grabcraft.com/search/${encodeURIComponent(query).replace(/%20/g, '+')}`, 'text/html')).text()
  const out: SearchHit[] = []
  for (const box of html.split('product-box').slice(1)) {
    const a = box.match(/<h3 class="name"><a href="(\/minecraft\/[^"#]+)" title="([^"]+)"/)
    if (!a) continue
    const cnt = box.match(/Block count:(?:&nbsp;|\s)*(\d+)/)
    const desc = box.match(/product-description">([^<]*)/)
    const img = box.match(/<img src="([^"]+)"/)
    out.push({ title: a[2], url: `https://www.grabcraft.com${a[1]}`, blocks: cnt ? Number(cnt[1]) : null, description: (desc?.[1] || '').trim(), thumbnail: img?.[1] || '' })
    if (out.length >= n) break
  }
  return out
}
