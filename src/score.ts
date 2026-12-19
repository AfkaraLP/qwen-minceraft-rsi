// Score an env: k rollouts of the current policy (one after another, each its own fresh server) → pass rate and mean
// reward in envs/scores/<id>.json, and the env's status for the loop:
//   after rollout 1, an early diagnosis can stop scoring: env_issue / grader_issue (→ fix)
//   10–90 % → pending (→ human review)
//   < 10 %  → diagnosed over the failed rollouts: env_issue / grader_issue (→ fix) or too_hard (model issue → split / ease)
//   ≥ 90 %  → diagnosed over the passing rollouts: env_issue / grader_issue (→ fix) or saturated (→ make harder)
// Usage: node src/score.ts <env.json> [k=8] [effort=high]     CHECK_ONLY=<run>: only the early diagnosis of a rollout
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { validateEnv } from "./env/spec.ts";
import { diagnose, type Diagnosis } from "./env/diagnose.ts";

const [file, kArg, effort = "high"] = process.argv.slice(2);
const k = Number(kArg ?? 8);
const spec = JSON.parse(readFileSync(file, "utf8"));
const PASS = 0.8; // a rollout passes at R >= 0.8 (main goal reached in good health)

if (process.env.CHECK_ONLY) { console.log(JSON.stringify(await diagnose(spec, [process.env.CHECK_ONLY], "early"), null, 2)); process.exit(0); }
const problems = validateEnv(spec);
if (problems.length) { console.log(`[score] ${spec.id}: invalid, not scored: ${problems.join("; ")}`); process.exit(0); }

const runsBefore = new Set(existsSync("runs") ? readdirSync("runs") : []);
const newRuns = () => readdirSync("runs").filter((d) => d.startsWith(`${spec.id}-`) && !d.includes("-play") && !runsBefore.has(d) && existsSync(`runs/${d}/trajectory.json`));
let early: Diagnosis | null = null, attempted = 0;
for (let i = 0; i < k; i++) {
  if (i === 1 && newRuns().length) {
    early = await diagnose(spec, newRuns().slice(0, 1), "early");
    console.log(`[score] ${spec.id}: early check → ${early.verdict}: ${early.reason.slice(0, 300)}`);
    if (early.verdict !== "ok") break;
  }
  attempted++;
  console.log(`[score] ${spec.id}: rollout ${i + 1}/${k}`);
  await new Promise<void>((ok) => {
    const p = spawn(process.execPath, ["src/run.ts", file, effort], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WATCH: "0" } });
    p.stdout.on("data", (d) => { for (const l of String(d).split("\n")) if (/^\[(env|grade)\]/.test(l)) console.log(`  ${l}`); });
    let err = "";
    p.stderr.on("data", (d) => { err = (err + d).slice(-3000); });
    p.on("exit", (code) => {
      if (code !== 0) console.log(`  [env] rollout failed (exit ${code}): ${err.split("\n").filter((l) => l.trim() && !/ExperimentalWarning|--trace-warnings/.test(l)).slice(-6).join(" | ")}`);
      ok();
    });
  });
}

const rollouts = newRuns().map((d) => ({ run: d, ...JSON.parse(readFileSync(`runs/${d}/trajectory.json`, "utf8")).summary }));
const R = rollouts.map((r) => r.R ?? 0);
const passRate = R.length ? R.filter((r) => r >= PASS).length / R.length : 0;
const meanR = R.length ? R.reduce((a, b) => a + b, 0) / R.length : 0;

// At either extreme, ask whose doing it is before acting on it (3 rollouts as evidence).
let diagnosis: Diagnosis | null = early && early.verdict !== "ok" ? early : null;
const full = rollouts.length >= Math.min(k, 4);
if (!diagnosis && full && (passRate < 0.1 || passRate >= 0.9)) {
  const mode = passRate < 0.1 ? "too_hard" : "too_easy";
  const byR = [...rollouts].sort((a, b) => (a.R ?? 0) - (b.R ?? 0));
  diagnosis = await diagnose(spec, (mode === "too_hard" ? byR : byR.reverse()).slice(0, 3).map((r) => r.run), mode);
  console.log(`[score] ${spec.id}: ${mode.replace("_", " ")} → ${diagnosis.verdict}: ${diagnosis.reason.slice(0, 300)}`);
}

const status = diagnosis?.verdict === "env_issue" ? "env_issue" : diagnosis?.verdict === "grader_issue" ? "grader_issue"
  : !rollouts.length ? null : passRate >= 0.9 ? "saturated" : passRate >= 0.1 ? "pending" : "too_hard";
const score = {
  id: spec.id, t: new Date().toISOString(), k: rollouts.length, attempted, effort, passRate, meanR,
  verdict: status === "env_issue" ? "environment issue" : status === "grader_issue" ? "grader issue" : status === "too_hard" ? "too hard (model issue)"
    : status === "saturated" ? "too easy (model is good at it)" : status ?? "no rollouts finished",
  check: early, diagnosis, runs: rollouts.map((r) => ({ run: r.run, R: r.R, end: r.end, calls: r.calls })),
};
// The score decides where the env goes next. Human decisions (approved/rejected) are kept.
if (status && !["approved", "rejected"].includes(spec.provenance?.review)) {
  spec.provenance = { ...spec.provenance, review: status, ...(diagnosis ? { notes: `${score.verdict}: ${diagnosis.reason}` } : {}) };
  writeFileSync(file, JSON.stringify(spec, null, 2));
}
mkdirSync("envs/scores", { recursive: true });
writeFileSync(`envs/scores/${spec.id}.json`, JSON.stringify(score, null, 2));
console.log(`[score] ${spec.id}: pass rate ${(passRate * 100).toFixed(0)}% over ${score.k}, mean R ${meanR.toFixed(2)} → ${score.verdict}`);
