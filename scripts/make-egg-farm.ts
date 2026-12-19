// Writes schematics/egg-farm-8.json: 8 chickens penned on a hopper that feeds a chest.
//   y=0  chest in the middle, stone ring    y=1  hopper (facing down) on the chest, stone ring
//   y=2-3  glass ring: chickens stand on the hopper; eggs they lay drop into it
import { writeFileSync } from "node:fs";
const blocks: [number, number, number, string][] = [];
for (let x = 0; x <= 2; x++) for (let z = 0; z <= 2; z++) {
  const mid = x === 1 && z === 1;
  blocks.push([x, 0, z, mid ? "chest[facing=south]" : "stone"]);
  blocks.push([x, 1, z, mid ? "hopper[facing=down]" : "stone"]);
  if (!mid) { blocks.push([x, 2, z, "glass"]); blocks.push([x, 3, z, "glass"]); }
}
const mobs = Array.from({ length: 8 }, () => [1, 2, 1, "chicken"]);
writeFileSync("schematics/egg-farm-8.json", JSON.stringify({
  name: "egg-farm-8",
  description: "8 chickens in a 1x1 glass pen standing on a hopper over a chest; every egg they lay is collected. 3x4x3, 34 blocks + 8 chickens.",
  size: [3, 4, 3], output: [1, 0, 1], afk: [1, 0, 5], blocks, mobs,
}, null, 1));
console.log(`${blocks.length} blocks, ${mobs.length} mobs`);
