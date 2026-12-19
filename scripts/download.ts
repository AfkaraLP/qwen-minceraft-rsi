import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { validateEnv } from "../src/env/spec.ts";

const [split = "signal", file] = process.argv.slice(2);
if (!["signal", "clean6", "hard6", "approved", "catalog"].includes(split)) {
  throw new Error("Choose signal, clean6, hard6, approved or catalog");
}
async function download() {
  const url = "https://huggingface.co/datasets/AfkaraLP/Qwen-RSI-Minecraft/resolve/main/" + split + ".jsonl";
  const response = await fetch(url);
  if (!response.ok) throw new Error("Dataset download failed " + response.status);
  return response.text();
}
const text = file ? readFileSync(file, "utf8") : await download();
const dir = "downloads/" + split;
const seen = new Set<string>();
const specs = text.trim().split("\n").map(line => {
  const row = JSON.parse(line);
  const spec = JSON.parse(row.spec_json);
  if (row.id !== spec.id || !/^[a-z0-9][a-z0-9-]*$/.test(row.id) || seen.has(row.id)) {
    throw new Error("Invalid or duplicate environment id");
  }
  const errors = validateEnv(spec);
  if (errors.length) throw new Error(row.id + " " + errors.join(", "));
  seen.add(row.id);
  return spec;
});
mkdirSync(dir, { recursive: true });
let added = 0;
for (const spec of specs) {
  const path = dir + "/" + spec.id + ".json";
  if (existsSync(path)) continue;
  writeFileSync(path, JSON.stringify(spec, null, 2) + "\n", { flag: "wx" });
  added++;
}
console.log("Validated", specs.length, "and added", added, "environments in", dir);
