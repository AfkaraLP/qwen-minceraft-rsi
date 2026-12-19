import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { validateEnv } from "../src/env/spec.ts";

const dirs = process.argv.slice(2);
if (!dirs.length) throw new Error("Specify an environment directory");
let total = 0;
for (const dir of dirs) {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith(".") || !name.endsWith(".json")) continue;
    const spec = JSON.parse(readFileSync(join(dir, name), "utf8"));
    const errors = validateEnv(spec);
    if (errors.length) {
      console.error(name, errors);
      process.exitCode = 1;
    }
    total++;
  }
}
if (!total) throw new Error("No JSON specs found");
console.log("Checked", total, "environments");
