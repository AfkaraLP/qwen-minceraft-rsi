// Writes schematics/cactus-farm-8.json: 8 cactus columns in a row (x odd), hoppers around them feeding one chest.
//   y=0  stone under the collector hoppers; chest at (17,0,2)
//   y=1  collector hoppers, rows z=0..2, x=0..16 facing east; x=17 turns south into a hopper facing down onto the chest
//   y=2  sand under each cactus (x odd, z=1); every other cell in z=0..2 a hopper facing down
//   y=3  cactus on the sand
//   y=4  oak fence line at z=0: cactus growing to y=4 touches it and breaks; the item drops onto the hoppers
import { writeFileSync } from "node:fs";
const blocks: [number, number, number, string][] = [];
for (let x = 0; x <= 16; x++) for (let z = 0; z <= 2; z++) {
  blocks.push([x, 0, z, "stone"]);
  blocks.push([x, 1, z, "hopper[facing=east]"]);
  const column = x % 2 === 1 && z === 1;
  blocks.push([x, 2, z, column ? "sand" : "hopper[facing=down]"]);
  if (column) blocks.push([x, 3, z, "cactus"]);
}
for (let x = 0; x <= 16; x++) blocks.push([x, 4, 0, "oak_fence"]);
blocks.push([17, 1, 0, "hopper[facing=south]"], [17, 1, 1, "hopper[facing=south]"], [17, 1, 2, "hopper[facing=down]"]);
blocks.push([17, 0, 0, "stone"], [17, 0, 1, "stone"], [17, 0, 2, "chest[facing=east]"]);
writeFileSync("schematics/cactus-farm-8.json", JSON.stringify({
  name: "cactus-farm-8",
  description: "8 cactus columns in a row; a fence line at height 2 breaks the growing cactus; hoppers under and around collect into one chest. 18x5x3.",
  size: [18, 5, 3], output: [17, 0, 2], afk: [9, 0, 5], blocks,
}, null, 1));
console.log(`${blocks.length} blocks`);
