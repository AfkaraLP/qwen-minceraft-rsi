// Env dashboard: every env in envs/, its setup rendered with real textures, its rollouts, and the human review.
// Usage: node src/dashboard.ts   → http://127.0.0.1:8766
import { createServer, type ServerResponse } from "node:http";
import { readFileSync, writeFileSync, readdirSync, existsSync, appendFileSync, statSync, watch, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { renderIso, type Cell } from "./render.ts";
import { validateEnv, type EnvSpec } from "./env/spec.ts";
import { loadSchematic } from "./env/runtime.ts";

const PORT = Number(process.env.PORT ?? 8766);
// No login: keep it on loopback, or a tailnet address (HOST=100.x.y.z), never a public or LAN interface.
const HOST = process.env.HOST ?? "127.0.0.1";
const DIRS = ["envs/canonical", "envs/examples", "envs/generated"];

type Entry = { spec: EnvSpec; file: string; dir: string };
function allEnvs(): Entry[] {
  return DIRS.filter(existsSync).flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("."))
    .flatMap((f) => { try { return [{ spec: JSON.parse(readFileSync(`${dir}/${f}`, "utf8")), file: `${dir}/${f}`, dir }]; } catch { return []; } }));
}
const find = (id: string) => allEnvs().find((e) => e.spec.id === id);

/** Rollouts of an env: runs/<id>-<time>/trajectory.json written by src/run.ts. */
function rollouts(id: string) {
  if (!existsSync("runs")) return [];
  return readdirSync("runs").filter((d) => d.startsWith(`${id}-`) && (existsSync(`runs/${d}/trajectory.json`) || existsSync(`runs/${d}/live.json`))).map((d) => {
    const done = existsSync(`runs/${d}/trajectory.json`);
    const f = `runs/${d}/${done ? "trajectory" : "live"}.json`;
    let t: any = {};
    try { t = JSON.parse(readFileSync(f, "utf8")); } catch {}
    // A live trace nobody has written to for 15 minutes belongs to a rollout that was killed.
    const stale = !done && Date.now() - statSync(f).mtimeMs > 15 * 60_000;
    const crashed = !done && t.status === "crashed";
    const s = done ? t.summary ?? {} : { end: crashed ? `crashed: ${String(t.error ?? "").slice(0, 160)}` : stale ? "aborted" : "running", calls: t.calls, generated: t.generated };
    const images = readdirSync(`runs/${d}`).filter((f) => f.endsWith(".png"));
    return { run: d, time: statSync(f).mtime.toISOString(), end: s.end, R: s.R, calls: s.calls, generated: s.generated, grades: s.grades ?? [], images, running: !done && !stale && !crashed, hasTrace: Array.isArray(t.messages) };
  }).sort((a, b) => b.time.localeCompare(a.time));
}

/** A rollout's full trace: messages, summary, images. */
function trace(run: string) {
  const d = `runs/${run.replace(/[^a-zA-Z0-9_.-]/g, "")}`;
  const done = existsSync(`${d}/trajectory.json`);
  const t = JSON.parse(readFileSync(`${d}/${done ? "trajectory" : "live"}.json`, "utf8"));
  const messages = t.messages ?? [...(t.designMessages ?? []), ...(t.buildMessages ?? [])];
  return { run, running: !done, summary: t.summary ?? { end: "running", calls: t.calls, generated: t.generated }, env: t.spec?.id ?? t.env, goal: t.spec?.goal,
    messages, images: readdirSync(d).filter((f) => f.endsWith(".png")) };
}

/** Cells the setup ops place (relative to the origin), for the preview render. */
function setupCells(spec: EnvSpec): { cells: Cell[]; mobs: string[] } {
  const m = new Map<string, string>(), mobs: string[] = [];
  const put = (x: number, y: number, z: number, b: string) => { const n = b.replace(/^minecraft:/, "").split(/[[{]/)[0]; n === "air" ? m.delete(`${x},${y},${z}`) : m.set(`${x},${y},${z}`, n); };
  for (const op of spec.setup) {
    if (op.op === "fill") {
      const [a, b] = [op.box.from, op.box.to];
      for (let x = Math.min(a[0], b[0]); x <= Math.max(a[0], b[0]); x++) for (let y = Math.min(a[1], b[1]); y <= Math.max(a[1], b[1]); y++)
        for (let z = Math.min(a[2], b[2]); z <= Math.max(a[2], b[2]); z++) put(x, y, z, op.block);
    } else if (op.op === "setblock") put(...op.at, op.block);
    else if (op.op === "schematic") {
      try { const s = loadSchematic(op.name); for (const [x, y, z, st] of s.blocks) put(op.at[0] + x, op.at[1] + y, op.at[2] + z, st); for (const mb of s.mobs ?? []) mobs.push(mb[3]); } catch {}
    } else if (op.op === "summon") mobs.push(`${op.entity}${(op.count ?? 1) > 1 ? ` ×${op.count}` : ""}${op.baby ? " (baby)" : ""}`);
  }
  const cells = [...m].map(([k, n]) => { const [x, y, z] = k.split(",").map(Number); return [x, y, z, n] as Cell; });
  // Superflat: show the ground under the site.
  if (spec.world.type === "flat" && cells.length) {
    const xs = cells.map((c) => c[0]), zs = cells.map((c) => c[2]), ys = cells.map((c) => c[1]);
    if (Math.min(...ys) >= 0) for (let x = Math.min(...xs) - 1; x <= Math.max(...xs) + 1; x++) for (let z = Math.min(...zs) - 1; z <= Math.max(...zs) + 1; z++)
      if (!m.has(`${x},-1,${z}`)) cells.push([x, -1, z, "grass_block"]);
  }
  return { cells, mobs };
}

const pngCache = new Map<string, Buffer>();
function icon(item: string): Buffer {
  if (pngCache.has(item)) return pngCache.get(item)!;
  let png: Buffer;
  const sprite = /torch|sapling|flower|poppy|dandelion|tulip|fern|rail|lever|ladder|vine|seagrass|kelp|lantern|chain|bars|sugar_cane|dead_bush/;
  if (existsSync(`assets/26.1/item/${item}.png`)) png = readFileSync(`assets/26.1/item/${item}.png`);
  else if (sprite.test(item) && existsSync(`assets/26.1/block/${item}.png`)) png = readFileSync(`assets/26.1/block/${item}.png`);
  else png = renderIso([[0, 0, 0, item]], { maxWidth: 64, views: 1, background: [42, 46, 54] });
  pngCache.set(item, png);
  return png;
}

function review(id: string, action: "approve" | "reject" | "send_back", note: string) {
  const e = find(id);
  if (!e) throw new Error(`no env ${id}`);
  // Never review an env nobody has played: it needs at least one scored rollout.
  if (!(score(id)?.k >= 1)) throw new Error("score this env first: review needs at least one rollout");
  const status = action === "approve" ? "approved" : action === "reject" ? "rejected" : "sent_back";
  e.spec.provenance = { ...e.spec.provenance, review: status as any, notes: note || e.spec.provenance.notes };
  writeFileSync(e.file, JSON.stringify(e.spec, null, 2));
  appendFileSync("envs/reviews.jsonl", JSON.stringify({ t: new Date().toISOString(), id, action, note }) + "\n");
  broadcast({ who: "you", kind: action, id });
  if (action === "reject") {
    // The ideation prompt reads these so the generator stops proposing this kind of env.
    let r: any[] = [];
    try { r = JSON.parse(readFileSync("envs/rejected.json", "utf8")); } catch {}
    r.push({ id, reason: note || "rejected in review" });
    writeFileSync("envs/rejected.json", JSON.stringify(r, null, 2));
  }
  if (action === "send_back") appendFileSync("envs/revise-queue.jsonl", JSON.stringify({ id, file: e.file, feedback: note }) + "\n");
  return status;
}

// ---------------------------------------------------------------- live updates (Server-Sent Events)
// Sources: file changes in envs/ and runs/ (any writer: Claude via MCP, qwen via author.ts, rollouts), and action
// reports POSTed by the MCP server. Every page gets each event and re-renders what changed.
const clients = new Set<ServerResponse>();
const recent: any[] = [];
function broadcast(ev: Record<string, unknown>) {
  const e = { t: new Date().toISOString(), ...ev };
  recent.push(e); if (recent.length > 50) recent.shift();
  for (const c of clients) c.write(`data: ${JSON.stringify(e)}\n\n`);
}
const debounce = new Map<string, NodeJS.Timeout>();
// A recursive watch on runs/ put an inotify watch on every folder of every rollout's server copy (~39k folders),
// hit the system limit (ENOSPC) and crash-looped the dashboard. Only files directly inside runs/<run>/ matter,
// so watch runs/ itself (new runs) and each run folder non-recursively; a failing watch never throws.
function onFile(dir: string, file: string) {
    if (!file || file.startsWith(".")) return;
  if (dir === "runs" ? !/^[^/]+\/(trajectory\.json|live\.json|[^/]+\.png)$/.test(file) : !file.endsWith(".json")) return;
  const key = `${dir}/${file}`;
  clearTimeout(debounce.get(key));
  debounce.set(key, setTimeout(() => {
    const id = dir === "runs" ? String(file).split("/")[0].replace(/-\d{13}$/, "") : String(file).replace(/\.json$/, "");
    broadcast({ who: "files", kind: dir === "runs" ? (String(file).endsWith("live.json") ? "turn" : "run_updated") : dir === "envs/scores" ? "scored" : "env_changed", id, run: dir === "runs" ? String(file).split("/")[0] : undefined, file: key });
    if (dir !== "runs") autoQueue();
  }, 300));
}
function safeWatch(path: string, cb: (file: string) => void) {
  try { const w = watch(path, (_type, f) => { if (f) cb(String(f)); }); w.on("error", (e) => { console.error(`watch ${path}: ${e.message}`); w.close(); }); return w; }
  catch (e) { console.error(`watch ${path}: ${(e as Error).message}`); return null; }
}
const runWatched = new Set<string>();
function watchRun(run: string) {
  if (runWatched.has(run) || run.startsWith(".")) return;
  try { if (!statSync(`runs/${run}`).isDirectory()) return; } catch { return; }
  runWatched.add(run);
  safeWatch(`runs/${run}`, (f) => onFile("runs", `${run}/${f}`));
}
for (const dir of [...DIRS, "envs/scores"]) { mkdirSync(dir, { recursive: true }); safeWatch(dir, (f) => onFile(dir, f)); }
mkdirSync("runs", { recursive: true });
safeWatch("runs", (f) => watchRun(f));
for (const run of readdirSync("runs")) watchRun(run);

// ---------------------------------------------------------------- jobs started from the page
// ideate / revise / split run author.ts (qwen authoring); score runs score.ts (k rollouts). Rollout jobs queue one at a
// time (each rollout starts its own Minecraft server). Output lines worth seeing go to the activity feed.
type Job = { n: number; kind: string; id?: string; args: string[]; env?: Record<string, string>; status: "queued" | "running" | "done" | "failed" | "cancelled"; log: string[]; pid?: number };
const jobs: Job[] = [];
let jobNo = 0;
// Jobs die with the dashboard (their Minecraft servers die with them via server.ts's exit handler).
const children = new Set<number>();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { for (const pid of children) { try { process.kill(-pid, "SIGTERM"); } catch {} } process.exit(0); });
/** Stop an env's scoring (queued and running, with its rollout and server) before it gets fixed. */
function cancelScoring(id: string) {
  for (const j of jobs.filter((j) => j.id === id && j.kind === "score" && (j.status === "queued" || j.status === "running"))) {
    if (j.status === "running" && j.pid) { try { process.kill(-j.pid, "SIGTERM"); } catch {} }
    j.status = "cancelled";
    broadcast({ who: "job", kind: "score_cancelled", id, job: j.n });
  }
}
function startJob(kind: string, args: string[], id?: string, env: Record<string, string> = {}) {
  if (kind === "fix" && id) cancelScoring(id);
  const job: Job = { n: ++jobNo, kind, id, args, env, status: "queued", log: [] };
  jobs.push(job);
  broadcast({ who: "job", kind: `${kind}_queued`, id, job: job.n });
  pump();
  return job;
}
function pump() {
  const busy = (rollout: boolean) => jobs.some((j) => j.status === "running" && (j.kind === "score") === rollout);
  // Score jobs start in random order, not queue order: the loop queues envs in directory (alphabetical) order, so a
  // big family early in the alphabet (cactus-*, plus its splits) would otherwise hog the scorer for hours.
  const queued = jobs.filter((j) => j.status === "queued");
  const scores = queued.filter((j) => j.kind === "score").sort(() => Math.random() - 0.5);
  for (const j of [...queued.filter((j) => j.kind !== "score"), ...scores]) {
    if (j.kind !== "play" && busy(j.kind === "score")) continue; // play servers start right away
    j.status = "running";
    broadcast({ who: "job", kind: `${j.kind}_started`, id: j.id, job: j.n });
    const p = spawn(process.execPath, j.args, { stdio: ["ignore", "pipe", "pipe"], detached: true, env: { ...process.env, ...j.env } }); // own group: killed with the dashboard
    children.add(p.pid!);
    j.pid = p.pid;
    p.on("exit", () => children.delete(p.pid!));
    const onLine = (d: Buffer) => {
      for (const l of String(d).split("\n")) {
        if (!l.trim()) continue;
        j.log.push(l); if (j.log.length > 400) j.log.shift();
        if (/^\[(score|author|play)\]|^  \[env\] (setup done|token budget|answered|agent stopped|died|goal|rollout failed)/.test(l)) broadcast({ who: "job", kind: "progress", id: j.id, job: j.n, line: l.trim().slice(0, 200) });
      }
    };
    p.stdout.on("data", onLine); p.stderr.on("data", (d) => { j.log.push(String(d).slice(0, 300)); });
    p.on("exit", (code) => { if (j.status === "cancelled") { pump(); return; } j.status = code === 0 ? "done" : "failed"; broadcast({ who: "job", kind: `${j.kind}_${j.status}`, id: j.id, job: j.n }); pump(); });
  }
}
const score = (id: string) => { try { return JSON.parse(readFileSync(`envs/scores/${id}.json`, "utf8")); } catch { return null; } };

// The automatic loop: every unscored env gets one score job (k rollouts; revised envs become unscored and get scored
// again); a too-hard env gets split once into sub-envs, a saturated one gets harder variants once.
let autoScore = process.env.AUTO_SCORE === "1";
// 8 rollouts per score (the GRPO group size): 2 only allows 0/50/100 %, too coarse for the 10–90 % band.
const AUTO_K = Number(process.env.AUTO_SCORE_K ?? 8);
const attempted = new Map<string, number>(); // id → spec file mtime when last queued
function autoQueue() {
  if (!autoScore) return;
  for (const { spec, file } of allEnvs()) {
    const st = spec.provenance?.review ?? "unscored";
    // Follow-ups only on a full score (AUTO_K rollouts); a partial one gets topped up first.
    const full = Math.max(score(spec.id)?.attempted ?? 0, score(spec.id)?.k ?? 0) >= AUTO_K;
    const follow = !full ? null : st === "too_hard" ? "split" : st === "saturated" ? "harden" : null;
    // Broken envs get fixed by qwen: invalid ones with their validation errors, task issues with the diagnosis.
    const broken = validateEnv(spec).length ? "invalid" : st === "env_issue" || st === "grader_issue" ? st : null;
    if (broken) {
      const key = `fix:${spec.id}:${statSync(file).mtimeMs}`;
      // Two tries per version of the env file: a single fix that runs out of budget used to leave the env broken for good.
      if ((attempted.get(key) ?? 0) < 2 && !jobs.some((j) => j.kind === "fix" && j.id === spec.id && (j.status === "queued" || j.status === "running"))) {
        attempted.set(key, (attempted.get(key) ?? 0) + 1);
        startJob("fix", ["src/author.ts", "fix", file], spec.id, broken !== "invalid" ? { FIX_NOTE: String(spec.provenance?.notes ?? "") } : {});
      }
      continue;
    }
    // Too hard (model issue): split first; if the split produced no sub-envs, make an easier variant instead.
    const splitDone = jobs.some((j) => j.kind === "split" && j.id === spec.id && (j.status === "done" || j.status === "failed"));
    if (st === "too_hard" && full && splitDone && !allEnvs().some((e) => e.spec.parent === spec.id) && !attempted.has(`ease:${spec.id}`)) {
      attempted.set(`ease:${spec.id}`, 1);
      startJob("ease", ["src/author.ts", "ease", file], spec.id);
      continue;
    }
    // `attempted` is lost on restart: an env that already has derived envs was split/hardened before, don't redo it.
    if (follow && !attempted.has(`${follow}:${spec.id}`) && !jobs.some((j) => j.kind === follow && j.id === spec.id) && !allEnvs().some((e) => e.spec.parent === spec.id)) {
      attempted.set(`${follow}:${spec.id}`, 1);
      startJob(follow, ["src/author.ts", follow, file], spec.id);
      continue;
    }
    // Unscored envs, and machine-scored ones with fewer rollouts than AUTO_K (top up); never after a human decision.
    const sc = score(spec.id);
    const needs = st === "unscored" || (["pending", "too_hard", "saturated"].includes(st) && Math.max(sc?.attempted ?? 0, sc?.k ?? 0) < AUTO_K);
    if (!needs || validateEnv(spec).length) continue;
    const mtime = statSync(file).mtimeMs;
    if (attempted.get(spec.id) === mtime) continue;
    if (jobs.some((j) => j.kind === "score" && j.id === spec.id && (j.status === "queued" || j.status === "running"))) continue;
    attempted.set(spec.id, mtime);
    startJob("score", ["src/score.ts", file, String(AUTO_K)], spec.id);
  }
  const active = (kind: string) => jobs.some((j) => j.kind === kind && (j.status === "queued" || j.status === "running"));
  // Envs the human sent back: qwen revises them (the revised env is unscored again and goes back through the loop).
  const rq = existsSync("envs/revise-queue.jsonl") ? readFileSync("envs/revise-queue.jsonl", "utf8").trim() : "";
  if (rq && !active("revise") && !attempted.has(`revise:${rq}`)) {
    attempted.set(`revise:${rq}`, 1);
    startJob("revise", ["src/author.ts", "revise"]);
  }
  // Keep a trickle of new envs: ideate 3 when fewer than 3 are unscored, at most one ideate per 20 minutes.
  const unscored = allEnvs().filter((e) => (e.spec.provenance?.review ?? "unscored") === "unscored").length;
  if (unscored < 3 && !active("ideate") && Date.now() - lastIdeate > 20 * 60_000) {
    lastIdeate = Date.now();
    startJob("ideate", ["src/author.ts", "ideate", "3"]);
  }
}
let lastIdeate = 0;
setTimeout(autoQueue, 2000);
setInterval(autoQueue, 5 * 60_000); // not every change touches a watched file (e.g. an ideate that saved nothing)

const send = (res: any, code: number, type: string, body: string | Buffer) => { res.writeHead(code, { "content-type": type, "cache-control": "no-store" }); res.end(body); };

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://x");
    const p = decodeURIComponent(url.pathname);
    if (p === "/") return send(res, 200, "text/html; charset=utf-8", PAGE);
    if (p === "/hl.js") return send(res, 200, "text/javascript; charset=utf-8", readFileSync(new URL("./web/hl.js", import.meta.url)));
    if (p === "/api/stream") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(`data: ${JSON.stringify({ kind: "hello", recent })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
      req.on("close", () => { clients.delete(res); clearInterval(ping); });
      return;
    }
    if (p === "/api/event" && req.method === "POST") {
      let body = "";
      for await (const c of req) body += c;
      broadcast(JSON.parse(body));
      return send(res, 200, "application/json", "{}");
    }
    if (p === "/api/envs") return send(res, 200, "application/json", JSON.stringify(allEnvs().map(({ spec, dir }) => ({
      id: spec.id, family: spec.family, goal: spec.goal, dir, source: spec.provenance?.source,
      // Envs that fail validation can't be run: shown as invalid (fix by Send Back / Claude), never scored.
      review: validateEnv(spec).length ? "invalid" : spec.provenance?.review ?? "unscored",
      runs: rollouts(spec.id).length, problems: validateEnv(spec).length, score: score(spec.id) }))));
    let m = p.match(/^\/api\/env\/([a-z0-9-]+)$/);
    if (m) {
      const e = find(m[1]);
      if (!e) return send(res, 404, "text/plain", "not found");
      const { mobs } = setupCells(e.spec);
      return send(res, 200, "application/json", JSON.stringify({ spec: e.spec, file: e.file, problems: validateEnv(e.spec), mobs, runs: rollouts(e.spec.id), score: score(e.spec.id),
        jobs: jobs.filter((j) => j.id === e.spec.id && (j.status === "running" || j.status === "queued")).map((j) => ({ n: j.n, kind: j.kind, status: j.status })) }));
    }
    m = p.match(/^\/render\/([a-z0-9-]+)\.png$/);
    if (m) {
      const e = find(m[1]);
      if (!e) return send(res, 404, "text/plain", "not found");
      return send(res, 200, "image/png", renderIso(setupCells(e.spec).cells, { maxWidth: 1100, background: [32, 35, 41] }));
    }
    // Target builds that block_pattern terms grade against.
    m = p.match(/^\/target\/([a-z0-9-]+)\/(\d+)\.png$/);
    if (m) {
      const t: any = find(m[1])?.spec.grading.terms[Number(m[2])];
      if (t?.kind !== "block_pattern") return send(res, 404, "text/plain", "not found");
      const s = loadSchematic(t.schematic);
      return send(res, 200, "image/png", renderIso(s.blocks.map(([x, y, z, st]) => [x, y, z, st.split("[")[0]] as Cell), { maxWidth: 1100, background: [32, 35, 41] }));
    }
    m = p.match(/^\/trace\/([^/]+)$/);
    if (m) return send(res, 200, "text/html; charset=utf-8", TRACE_PAGE);
    m = p.match(/^\/api\/trace\/([^/]+)$/);
    if (m) { try { return send(res, 200, "application/json", JSON.stringify(trace(m[1]))); } catch { return send(res, 404, "text/plain", "no trace"); } }
    m = p.match(/^\/icon\/([a-z0-9_]+)\.png$/);
    if (m) return send(res, 200, "image/png", icon(m[1]));
    m = p.match(/^\/runs\/([^/]+)\/([^/]+\.png)$/);
    if (m && existsSync(`runs/${m[1]}/${m[2]}`)) return send(res, 200, "image/png", readFileSync(`runs/${m[1]}/${m[2]}`));
    if (p === "/api/job" && req.method === "POST") {
      let body = "";
      for await (const c of req) body += c;
      const { kind, id, n, k } = JSON.parse(body);
      const e = id ? find(id) : undefined;
      if (id && !e) return send(res, 404, "text/plain", `no env ${id}`);
      const args = kind === "ideate" ? ["src/author.ts", "ideate", String(Math.min(10, Number(n) || 3))]
        : kind === "revise" ? ["src/author.ts", "revise"]
        : kind === "split" && e ? ["src/author.ts", "split", e.file]
        : kind === "score" && e ? ["src/score.ts", e.file, String(Math.min(16, Number(k) || 4))]
        : kind === "play" && e ? ["src/play.ts", e.file]
        : kind === "harden" && e ? ["src/author.ts", "harden", e.file]
        : kind === "fix" && e ? ["src/author.ts", "fix", e.file]
        : kind === "ease" && e ? ["src/author.ts", "ease", e.file]
        : null;
      if (!args) return send(res, 400, "text/plain", "bad job");
      // A manual fix of a diagnosed env gets the diagnosis too, as in the auto-loop.
      const st = e?.spec.provenance?.review;
      const j = startJob(kind, args, id, kind === "fix" && (st === "env_issue" || st === "grader_issue") ? { FIX_NOTE: String(e!.spec.provenance?.notes ?? "") } : {});
      return send(res, 200, "application/json", JSON.stringify({ job: j.n, status: j.status }));
    }
    if (p === "/api/autoscore") {
      if (req.method === "POST") { let body = ""; for await (const c of req) body += c; autoScore = !!JSON.parse(body).on; broadcast({ who: "you", kind: autoScore ? "auto-score on" : "auto-score off" }); autoQueue(); }
      return send(res, 200, "application/json", JSON.stringify({ on: autoScore, k: AUTO_K }));
    }
    if (p === "/api/jobs") return send(res, 200, "application/json", JSON.stringify(jobs.slice(-20).map((j) => ({ n: j.n, kind: j.kind, id: j.id, status: j.status, tail: j.log.slice(-15) }))));
    if (p === "/api/review" && req.method === "POST") {
      let body = "";
      for await (const c of req) body += c;
      const { id, action, note } = JSON.parse(body);
      if (!["approve", "reject", "send_back"].includes(action)) return send(res, 400, "text/plain", "bad action");
      try { return send(res, 200, "application/json", JSON.stringify({ review: review(id, action, String(note ?? "")) })); }
      catch (e) { return send(res, 409, "text/plain", (e as Error).message); }
    }
    send(res, 404, "text/plain", "not found");
  } catch (e) { send(res, 500, "text/plain", String((e as Error).message)); }
}).listen(PORT, HOST, () => console.log(`env dashboard on http://${HOST}:${PORT}`));

// ---------------------------------------------------------------- page (client code in String.raw: no escape surprises)
const PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Env Dashboard</title>
<style>
  :root { --bg:#14161a; --panel:#1b1e24; --line:#2f343d; --fg:#c9cdd4; --hi:#f1f3f6; --dim:#7d8490; --shadow:4px 4px 0 rgba(0,0,0,.45);
          --pending:#e0a93a; --approved:#4cc38a; --rejected:#e5534b; --sent_back:#9b7cf0; --unscored:#7d8490; --saturated:#5b8def; --too_hard:#c2410c; --invalid:#a1a1aa; --env_issue:#db2777; --grader_issue:#d946ef; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.5 system-ui, sans-serif; display:grid; grid-template-columns:380px 1fr; height:100vh; }
  aside { border-right:1px solid var(--line); display:flex; flex-direction:column; min-height:0; }
  header { padding:16px; border-bottom:1px solid var(--line); }
  h1 { margin:0 0 10px; font-size:20px; color:var(--hi); }
  input, select, textarea, button { font:inherit; color:var(--hi); background:var(--panel); border:1px solid var(--line); border-radius:6px; padding:6px 10px; }
  .filters { display:flex; gap:8px; } .filters input { flex:1; }
  #list { overflow:auto; padding:8px; }
  .item { padding:10px 12px; margin:6px 4px; background:var(--panel); border:1px solid var(--line); border-radius:6px; cursor:pointer; }
  .item:hover { border-color:#566072; } .item.on { border-color:var(--hi); box-shadow:var(--shadow); }
  .item .id { color:var(--hi); font-weight:600; } .item .meta { font-size:13px; color:var(--dim); }
  .pill { display:inline-block; font-size:12px; font-weight:600; padding:1px 8px; border-radius:10px; color:#111; }
  main { overflow:auto; padding:24px 32px 80px; }
  h2 { color:var(--hi); margin:0 0 4px; font-size:24px; } h3 { color:var(--hi); margin:28px 0 10px; font-size:17px; }
  .goal { font-size:17px; color:var(--hi); max-width:900px; }
  .card { background:var(--panel); border:1px solid var(--line); border-radius:8px; box-shadow:var(--shadow); padding:14px 18px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(260px,1fr)); gap:14px; }
  .kv { display:grid; grid-template-columns:110px 1fr; gap:2px 10px; font-size:14px; } .kv b { color:var(--dim); font-weight:500; }
  .kit { display:flex; flex-wrap:wrap; gap:8px; }
  .slot { position:relative; width:52px; height:52px; background:#2a2e36; border:2px solid #0d0e11; border-radius:4px; display:grid; place-items:center; }
  .slot img { width:40px; height:40px; image-rendering:pixelated; object-fit:contain; }
  .slot span { position:absolute; right:3px; bottom:0; font-size:13px; font-weight:700; color:#fff; text-shadow:2px 2px 0 #000; }
  .render { max-width:100%; border:1px solid var(--line); border-radius:8px; box-shadow:var(--shadow); background:#202329; }
  table { border-collapse:collapse; width:100%; font-size:14px; } td, th { text-align:left; padding:7px 10px; border-bottom:1px solid var(--line); vertical-align:top; } th { color:var(--hi); }
  .problems { color:var(--rejected); }
  .actions { display:flex; gap:10px; align-items:flex-start; flex-wrap:wrap; }
  .actions textarea { flex:1; min-width:320px; min-height:64px; }
  button { cursor:pointer; font-weight:600; box-shadow:2px 2px 0 rgba(0,0,0,.5); }
  button.approve { border-color:var(--approved); } button.reject { border-color:var(--rejected); } button.send_back { border-color:var(--sent_back); }
  pre { background:#101216; border:1px solid var(--line); border-radius:6px; padding:12px; overflow:auto; font-size:12.5px; max-height:500px; }
  .empty { color:var(--dim); }
  .gen { display:flex; gap:8px; margin-top:10px; } .gen input { width:56px; }
  .score { display:inline-block; font-size:12px; font-weight:600; padding:1px 8px; border-radius:10px; border:1px solid var(--line); color:var(--hi); }
  #feed { border-top:1px solid var(--line); max-height:30vh; overflow:auto; padding:8px 16px 12px; font-size:13px; flex-shrink:0; }
  .feedhead { color:var(--hi); font-weight:600; margin-bottom:6px; } #live { color:var(--dim); } #live.on { color:var(--approved); }
  .ev { color:var(--dim); padding:2px 0; } .ev b { color:var(--fg); font-weight:600; } .ev a { color:var(--hi); cursor:pointer; }
  .flash { animation: flash 1.2s ease-out; } @keyframes flash { from { box-shadow: 0 0 0 2px var(--pending); } to { box-shadow: 0 0 0 0 transparent; } }
  a.tl { color:var(--hi); font-weight:600; font-size:13px; }
  .bar { height:8px; background:#2a2e36; border-radius:4px; overflow:hidden; } .bar i { display:block; height:100%; background:var(--approved); }
  #mbar { display:none; }
  /* Phones: one column, either the list or the selected env (back bar / browser back returns to the list). */
  @media (max-width: 760px) {
    body { display:block; height:auto; }
    aside { border-right:0; min-height:100vh; }
    #list { overflow:visible; }
    #feed { max-height:35vh; }
    main { display:none; overflow:visible; padding:12px 14px 60px; }
    body.detail aside { display:none; } body.detail main { display:block; }
    body.detail #mbar { display:block; position:sticky; top:0; z-index:5; background:var(--bg); border-bottom:1px solid var(--line); padding:8px 14px; }
    input, select, textarea { font-size:16px; }
    .filters input { min-width:0; } .filters select { max-width:45%; }
    h2 { font-size:20px; overflow-wrap:anywhere; } .goal { font-size:16px; }
    .kv { grid-template-columns:90px 1fr; } .kv span { overflow-wrap:anywhere; }
    .grid { grid-template-columns:1fr; }
    .actions textarea { min-width:0; width:100%; flex-basis:100%; }
    table { display:block; overflow-x:auto; }
    .render { max-width:100% !important; }
    pre { max-width:100%; }
    button { padding:8px 12px; }
  }
</style></head>
<body>
<nav id="mbar"><button id="back">← Envs</button></nav>
<aside>
  <header><h1>Envs</h1>
    <div class="filters"><input id="q" placeholder="Search"><select id="status"><option value="">All</option><option value="pending">pending review</option><option>unscored</option><option value="too_hard">too hard</option><option>saturated</option><option>approved</option><option>rejected</option><option value="sent_back">sent back</option><option>invalid</option><option value="env_issue">env issue</option><option value="grader_issue">grader issue</option></select></div>
    <div class="gen"><button data-job="ideate">New Envs</button><input id="ideaN" type="number" min="1" max="10" value="3" title="How many"><button data-job="revise" title="Revise the envs you sent back">Revise Sent Back</button></div>
    <label style="display:block;margin-top:8px;font-size:13px;color:var(--dim)"><input type="checkbox" id="auto"> Auto loop: score, diagnose extremes, fix env/grader issues, split or ease too hard, harden too easy</label>
    <div id="count" class="meta" style="margin-top:8px;color:var(--dim);font-size:13px"></div>
  </header>
  <div id="list"></div>
  <div id="feed"><div class="feedhead"><span id="live">●</span> Activity</div><div id="events"></div></div>
</aside>
<main id="detail"><p class="empty">Pick an env.</p></main>
<script src="/hl.js"></script>
<script>
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const LABEL = { pending: "pending review", too_hard: "too hard", sent_back: "sent back", env_issue: "env issue", grader_issue: "grader issue" };
const pill = (r) => '<span class="pill" style="background:var(--' + r + ')">' + (LABEL[r] ?? r) + "</span>";
let envs = [], current = null;

async function loadList() {
  envs = await (await fetch("/api/envs")).json();
  renderList();
  const id = location.hash.slice(1);
  if (id && !current) show(id);
}
function renderList() {
  const q = $("#q").value.toLowerCase(), st = $("#status").value;
  const list = envs.filter((e) => (!st || e.review === st) && (!q || (e.id + " " + e.family + " " + e.goal).toLowerCase().includes(q)));
  $("#count").textContent = list.length + " of " + envs.length + " envs";
  $("#list").innerHTML = list.map((e) => '<div class="item' + (e.id === current ? " on" : "") + '" data-id="' + esc(e.id) + '">' +
    '<div class="id">' + esc(e.id) + "</div>" +
    '<div class="meta">' + pill(e.review) + " " + esc(e.family) + " · " + esc(e.dir.replace("envs/", "")) + (e.score ? ' · <span class="score" title="pass rate over ' + e.score.k + ' rollouts">' + Math.round(e.score.passRate * 100) + "%</span>" : e.runs ? " · " + e.runs + " runs" : "") + (e.problems ? ' · <span class="problems">' + e.problems + (e.problems === 1 ? " problem" : " problems") + "</span>" : "") + "</div></div>").join("");
}
$("#list").addEventListener("click", (ev) => { const it = ev.target.closest(".item"); if (it) show(it.dataset.id); });
$("#q").addEventListener("input", renderList); $("#status").addEventListener("change", renderList);
function backToList() { current = null; document.body.classList.remove("detail"); renderList(); }
$("#back").addEventListener("click", () => { if (location.hash) location.hash = ""; else backToList(); });
addEventListener("hashchange", () => { const id = decodeURIComponent(location.hash.slice(1)); if (!id) backToList(); else if (id !== current) show(id); });

function termText(t) {
  const region = (b) => b ? "[" + b.from.join(",") + "]→[" + b.to.join(",") + "]" : "";
  const what = t.item ?? t.block ?? t.entity ?? t.id ?? t.dimension ?? t.schematic ?? (t.match !== undefined ? '"' + t.match + '"' : "") ?? "";
  const n = t.count ?? t.delta ?? t.target ?? "";
  return esc(t.kind) + " · " + esc(what) + (n !== "" ? " ×" + esc(n) : "") + (t.region ? " in " + region(t.region) : "") + (t.rubric ? "<br><i>" + esc(t.rubric) + "</i>" : "");
}

async function show(id) {
  current = id; if (location.hash.slice(1) !== id) location.hash = id; renderList();
  document.body.classList.add("detail"); if (matchMedia("(max-width: 760px)").matches) scrollTo(0, 0);
  const d = await (await fetch("/api/env/" + encodeURIComponent(id))).json();
  const s = d.spec, w = s.world, p = s.player, r = s.provenance ?? {};
  const kit = p.inventory.length ? p.inventory.map((i) => '<div class="slot" title="' + esc(i.item) + '"><img src="/icon/' + esc(i.item) + '.png" alt="' + esc(i.item) + '">' + (i.count > 1 ? "<span>" + i.count + "</span>" : "") + "</div>").join("") : '<span class="empty">Empty inventory</span>';
  const runs = d.runs.length ? "<table><tr><th>Run</th><th>End</th><th>R</th><th>Calls</th><th>Grades</th></tr>" + d.runs.map((x) =>
    "<tr><td>" + esc(x.time.slice(0, 16).replace("T", " ")) + (x.hasTrace ? '<br><a class="tl" href="/trace/' + encodeURIComponent(x.run) + '" target="_blank">' + (x.running ? "Follow Live" : "View Trace") + "</a>" : "") + "</td><td>" + (x.running ? '<span style="color:var(--pending)">running</span>' : esc(x.end)) + "</td><td><b>" + (x.R ?? 0).toFixed(2) + '</b><div class="bar"><i style="width:' + Math.round((x.R ?? 0) * 100) + '%"></i></div></td><td>' + esc(x.calls) + "</td><td>" +
    x.grades.map((g) => esc(g.kind) + " " + g.score.toFixed(2) + ' <span style="color:var(--dim)">' + esc(g.note) + "</span>").join("<br>") +
    x.images.map((im) => '<br><img class="render" style="max-width:420px;margin-top:6px" src="/runs/' + esc(x.run) + "/" + esc(im) + '">').join("") + "</td></tr>").join("") + "</table>" : '<p class="empty">No rollouts yet: node src/run.ts ' + esc(d.file) + "</p>";
  $("#detail").innerHTML =
    "<h2>" + esc(s.id) + "</h2>" +
    '<div style="margin-bottom:12px">' + pill(d.problems.length ? "invalid" : r.review ?? "unscored") + ' <span style="color:var(--dim)">' + esc(s.family) + " · " + esc(r.source) + (r.author ? " (" + esc(r.author) + ")" : "") + (s.parent ? " · sub-env of " + esc(s.parent) : "") + " · " + esc(d.file) + "</span></div>" +
    '<div class="goal">' + esc(s.goal) + "</div>" +
    (d.problems.length ? '<p class="problems">Validation: ' + d.problems.map(esc).join("; ") + "</p>" : "") +
    "<h3>Score</h3>" + (d.score ? '<p><b style="color:var(--hi);font-size:18px">' + Math.round(d.score.passRate * 100) + "% pass</b> over " + d.score.k + " rollouts · mean R " + d.score.meanR.toFixed(2) + " · <b>" + esc(d.score.verdict) + '</b> <span style="color:var(--dim)">(' + esc(d.score.t.slice(0, 16).replace("T", " ")) + ")</span></p>" : '<p class="empty">Not scored yet.</p>') +
    (d.score?.check ? '<p style="color:var(--dim)">Early check after rollout 1: <b>' + esc(d.score.check.verdict.replace("_", " ")) + "</b>: " + esc(d.score.check.reason) + "</p>" : "") +
    (d.score?.diagnosis && d.score.diagnosis !== d.score.check ? '<p>Diagnosis: <b>' + esc(d.score.diagnosis.verdict.replace("_", " ")) + "</b>: " + esc(d.score.diagnosis.reason) + "</p>" : "") +
    (d.jobs.length ? '<p style="color:var(--pending)">' + d.jobs.map((j) => esc(j.kind) + " " + esc(j.status)).join(", ") + "</p>" : "") +
    '<div class="actions"><button data-job="score">Score</button><input id="scoreK" type="number" min="1" max="16" value="8" style="width:64px" title="Rollouts"> rollouts <button data-job="split" title="qwen splits this env into easier sub-envs">Split Into Sub-Envs</button> <button data-job="harden" title="qwen makes harder variants of this env">Make Harder</button> <button data-job="fix" title="qwen fixes validation errors or the diagnosed env/grader issue">Fix</button> <button data-job="ease" title="qwen makes an easier variant">Make Easier</button> <button data-job="play" title="Start this env on a server and join it yourself">Play It Myself</button></div>' +
    '<p id="playinfo" style="color:var(--dim)"></p>' +
    "<h3>Review</h3>" + (!(d.score && d.score.k >= 1)
      ? '<p class="empty">Review opens once the env has been scored (at least one rollout).</p>'
      : '<div class="actions"><textarea id="note" placeholder="Reason or feedback (sent to the generator for send back, to ideation for reject)">' + esc(r.notes ?? "") + "</textarea>" +
        '<button class="approve" data-a="approve">Approve</button><button class="send_back" data-a="send_back">Send Back</button><button class="reject" data-a="reject">Reject</button></div>') +
    '<h3>Start</h3><div class="grid">' +
    '<div class="card kv"><b>World</b><span>' + (w.map ? 'map <a style="color:var(--hi)" href="' + esc(w.map.url) + '">' + esc(w.map.note || w.map.url.split("/").pop()) + "</a>" : esc(w.type) + " · seed " + esc(w.seed)) + "</span><b>Dimension</b><span>" + esc(w.dimension) + "</span><b>Difficulty</b><span>" + esc(w.difficulty) + "</span><b>Time</b><span>" + esc(w.time) + " · " + esc(w.weather) + "</span><b>Gamerules</b><span>" + esc(Object.entries(w.gamerules).map(([k, v]) => k + "=" + v).join(", ") || "default") + "</span></div>" +
    '<div class="card kv"><b>Gamemode</b><span>' + esc(p.gamemode) + "</span><b>Health</b><span>" + p.health + "/20</span><b>Food</b><span>" + p.food + "/20</span><b>Spawn</b><span>" + esc(Array.isArray(p.spawn) ? p.spawn.join(", ") : p.spawn) + "</span><b>Tools</b><span>" + esc(s.agent.tools.join(", ")) + "</span><b>Budget</b><span>" + s.agent.budgetTokens + " tokens</span></div>" +
    '</div><h3>Kit</h3><div class="kit">' + kit + "</div>" +
    "<h3>Site</h3>" + (s.setup.length ? '<img class="render" src="/render/' + esc(s.id) + '.png">' + (d.mobs.length ? '<p style="color:var(--dim)">Mobs: ' + d.mobs.map(esc).join(", ") + "</p>" : "") : '<p class="empty">No setup: the agent starts in the generated world.</p>') +
    s.grading.terms.map((t, i) => t.kind === "block_pattern" ? "<h3>Target Build</h3><p style=\"color:var(--dim);margin-top:-6px\">" + esc(t.schematic) + " at " + esc(t.at.join(", ")) + ", graded by block_pattern (needs " + Math.round(t.minMatch * 100) + "% of its blocks)</p>" + '<img class="render" src="/target/' + esc(s.id) + "/" + i + '.png">' : "").join("") +
    "<h3>Grading</h3><p style=\"color:var(--dim);margin-top:-6px\">" + (s.grading.combine === "max" ? "Highest milestone reached" : "Weighted average of the terms") + (s.grading.healthMultiplier === false ? "" : ", × health/20") + "</p>" +
    "<table><tr><th>Weight</th><th>Term</th></tr>" + s.grading.terms.map((t) => "<tr><td>" + t.weight + "</td><td>" + termText(t) + "</td></tr>").join("") + "</table>" +
    (s.subEnvs?.length ? "<h3>Sub-envs</h3><p>" + s.subEnvs.map(esc).join(", ") + "</p>" : "") +
    (s.knobs ? "<h3>Knobs</h3><p>" + Object.entries(s.knobs).map(([k, v]) => "<b>" + esc(k) + "</b>: " + esc(v)).join("<br>") + "</p>" : "") +
    "<h3>Rollouts</h3>" + runs +
    "<h3>Spec</h3>" + hlCopyWrap("<pre>" + hlJson(JSON.stringify(s, null, 2)) + "</pre>");
}
async function job(kind, id) {
  const body = { kind, id, n: Number($("#ideaN")?.value), k: Number($("#scoreK")?.value) };
  const r = await fetch("/api/job", { method: "POST", body: JSON.stringify(body) });
  if (!r.ok) alert(await r.text());
}
document.addEventListener("click", (ev) => {
  const k = ev.target.dataset?.job;
  if (!k) return;
  job(k, ["score", "split", "play", "harden", "fix", "ease"].includes(k) ? current : undefined);
});
$("#detail").addEventListener("click", async (ev) => {
  const a = ev.target.dataset?.a;
  if (!a || !current) return;
  const note = $("#note").value;
  if (a !== "approve" && !note.trim()) { $("#note").focus(); $("#note").placeholder = "Please say why (" + a.replace("_", " ") + " needs a reason)"; return; }
  const rr = await fetch("/api/review", { method: "POST", body: JSON.stringify({ id: current, action: a, note }) });
  if (!rr.ok) { alert(await rr.text()); return; }
  await loadList(); show(current);
});
// Live updates: refresh the list on any change, the open env when it is the one that changed.
const KIND = { scored: "scored", progress: "", saved: "saved", revised: "revised", env_changed: "changed", run_updated: "run updated", run_started: "started a run of", rendered: "rendered", guide: "read the guide", approve: "approved", reject: "rejected", send_back: "sent back" };
function addEvent(e) {
  if (!e.kind || e.kind === "hello") return;
  const who = e.who === "files" ? "" : "<b>" + esc(e.who) + "</b> ";
  const row = document.createElement("div");
  row.className = "ev";
  const what = e.kind === "progress" ? esc(e.line) : esc(KIND[e.kind] ?? e.kind.replace(/_/g, " ")) + (e.id ? ' <a data-id="' + esc(e.id) + '">' + esc(e.id) + "</a>" : "");
  row.innerHTML = esc((e.t ?? "").slice(11, 19)) + " " + who + what;
  $("#events").prepend(row);
}
$("#events").addEventListener("click", (ev) => { const id = ev.target.dataset?.id; if (id) show(id); });
let refresh = null;
function connect() {
  const es = new EventSource("/api/stream");
  es.onopen = () => $("#live").classList.add("on");
  es.onerror = () => $("#live").classList.remove("on");
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.kind === "hello") { (e.recent ?? []).forEach(addEvent); return; }
    addEvent(e);
    if (e.kind === "progress" && /ready: join/.test(e.line ?? "") && e.id === current && $("#playinfo")) $("#playinfo").textContent = e.line.replace("[play] ", "") + ". Say !grade in chat to grade your run.";
    if (["guide", "rendered", "progress", "turn"].includes(e.kind)) return;
    clearTimeout(refresh);
    refresh = setTimeout(async () => {
      await loadList();
      const it = document.querySelector('.item[data-id="' + CSS.escape(e.id ?? "") + '"]');
      if (it) it.classList.add("flash");
      if (current && current === e.id) show(current);
    }, 250);
  };
}
fetch("/api/autoscore").then((r) => r.json()).then((s) => { $("#auto").checked = s.on; });
$("#auto").addEventListener("change", (ev) => fetch("/api/autoscore", { method: "POST", body: JSON.stringify({ on: ev.target.checked }) }));
connect();
loadList();
</script></body></html>`;

const TRACE_PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Trace</title>
<style>
  :root { --bg:#14161a; --panel:#1b1e24; --line:#2f343d; --fg:#c9cdd4; --hi:#f1f3f6; --dim:#7d8490; --code:#101216; --accent:#e0a93a; --ok:#4cc38a; --bad:#e5534b; --think:#9b7cf0; }
  body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.55 system-ui, sans-serif; }
  main { max-width:1100px; margin:0 auto; padding:28px 32px 120px; }
  h1 { color:var(--hi); font-size:22px; margin:0 0 4px; } .sub { color:var(--dim); margin-bottom:18px; }
  .goal { color:var(--hi); font-size:17px; margin-bottom:16px; }
  .turn { border-left:3px solid var(--line); padding:2px 0 2px 16px; margin:18px 0; }
  .turn.tool { border-color:#566072; } .turn.user { border-color:var(--accent); } .turn.call { border-color:var(--ok); }
  .label { font-size:12px; font-weight:700; color:var(--dim); margin-bottom:4px; }
  details > summary { cursor:pointer; color:var(--think); font-size:13px; font-weight:600; }
  details pre { color:#bcb3d9; }
  pre { background:var(--code); border:1px solid var(--line); border-radius:6px; padding:10px 12px; overflow:auto; font-size:12.5px; margin:6px 0; white-space:pre-wrap; word-break:break-word; }
  pre.code { color:#e6e8eb; white-space:pre; } .err { color:var(--bad); }
  .say { color:var(--hi); white-space:pre-wrap; }
  table { border-collapse:collapse; width:100%; font-size:14px; } td, th { text-align:left; padding:6px 10px; border-bottom:1px solid var(--line); } th { color:var(--hi); }
  img { max-width:100%; border:1px solid var(--line); border-radius:8px; margin-top:8px; }
  .live { color:var(--accent); font-weight:700; }
  .nav { position:sticky; top:0; background:var(--bg); padding:10px 0; border-bottom:1px solid var(--line); margin-bottom:10px; font-size:13px; color:var(--dim); }
  .nav label { margin-right:14px; cursor:pointer; }
  @media (max-width: 760px) { main { padding:14px 12px 80px; } h1 { font-size:18px; overflow-wrap:anywhere; } .turn { padding-left:10px; } table { display:block; overflow-x:auto; } }
</style></head><body><main id="m">Loading…</main>
<script src="/hl.js"></script>
<script>
const run = decodeURIComponent(location.pathname.split("/").pop());
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
let showThinking = false, showSystem = false, lastLen = -1;
function codeOf(tc) { try { const a = JSON.parse(tc.function.arguments); return a.code ?? a.text ?? tc.function.arguments; } catch { return tc.function.arguments; } }
async function load() {
  const r = await fetch("/api/trace/" + encodeURIComponent(run));
  if (!r.ok) { document.getElementById("m").textContent = "No trace for " + run; return; }
  const t = await r.json();
  if (t.messages.length === lastLen && !t.running) return;
  lastLen = t.messages.length;
  const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 40;
  const s = t.summary ?? {};
  let calls = 0, h = "<h1>" + esc(t.env) + "</h1><div class='sub'>" + esc(run) + " · " + (t.running ? "<span class='live'>● running</span>" : esc(s.end) + " · R " + (s.R ?? 0).toFixed(2)) + " · " + esc(s.calls ?? "?") + " calls · " + esc(s.generated ?? "?") + " generated tokens</div>";
  if (t.goal) h += "<div class='goal'>" + esc(t.goal) + "</div>";
  h += "<div class='nav'><label><input type='checkbox' id='th' " + (showThinking ? "checked" : "") + "> Expand thinking</label><label><input type='checkbox' id='sy' " + (showSystem ? "checked" : "") + "> Show system prompt</label></div>";
  if (!t.running && s.grades?.length) h += "<table><tr><th>Grade</th><th>Score</th><th>Note</th></tr>" + s.grades.map((g) => "<tr><td>" + esc(g.kind) + " (w " + g.weight + ")</td><td>" + g.score.toFixed(2) + "</td><td>" + esc(g.note) + "</td></tr>").join("") + "</table>";
  for (const im of t.images) h += "<img src='/runs/" + encodeURIComponent(run) + "/" + encodeURIComponent(im) + "'>";
  for (const m of t.messages) {
    if (m.role === "system") { if (showSystem) h += "<div class='turn'><div class='label'>SYSTEM</div><pre>" + hlText(m.content) + "</pre></div>"; continue; }
    if (m.role === "user") { h += "<div class='turn user'><div class='label'>" + (String(m.content).startsWith("[env]") ? "ENV" : "TASK") + "</div><pre>" + hlText(typeof m.content === "string" ? m.content : JSON.stringify(m.content)) + "</pre></div>"; continue; }
    if (m.role === "assistant") {
      h += "<div class='turn call'>";
      if (m.reasoning_content) h += "<details" + (showThinking ? " open" : "") + "><summary>Thinking (" + m.reasoning_content.length + " chars)</summary><pre>" + esc(m.reasoning_content) + "</pre></details>";
      if (m.content) h += "<div class='say'>" + esc(m.content) + "</div>";
      for (const tc of m.tool_calls ?? []) h += "<div class='label'>" + esc(tc.function.name).toUpperCase() + " #" + (++calls) + "</div>" + hlCopyWrap("<pre class='code'>" + (tc.function.name === "run_code" ? hlJs(codeOf(tc)) : hlText(codeOf(tc))) + "</pre>");
      h += "</div>"; continue;
    }
    if (m.role === "tool") h += "<div class='turn tool'><div class='label'>RESULT</div><pre" + (/^Error|\nError/.test(m.content) ? " class='err'" : "") + ">" + hlText(m.content) + "</pre></div>";
  }
  if (t.running) h += "<p class='live'>● waiting for the next turn…</p>";
  document.getElementById("m").innerHTML = h;
  document.getElementById("th").onchange = (e) => { showThinking = e.target.checked; lastLen = -1; load(); };
  document.getElementById("sy").onchange = (e) => { showSystem = e.target.checked; lastLen = -1; load(); };
  if (t.running && atBottom) window.scrollTo(0, document.body.scrollHeight);
}
load();
// Live: reload when this run writes a turn or finishes.
const es = new EventSource("/api/stream");
es.onmessage = (ev) => { const e = JSON.parse(ev.data); if (e.run === run) load(); };
</script></body></html>`;
