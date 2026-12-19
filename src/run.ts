import { loopDirectionError } from "./loopDirection.ts";
// Generic rollout for an EnvSpec (schema 2): world from the spec, setup, the agent with the spec's tools, grading.
// Usage: node src/run.ts <path/to/env.json> [effort=high]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import vm from "node:vm";
import { variant, baseline, audit } from "./trainingChecks.ts";
import { actionLimit, usedBudget } from "./turnBudget.ts";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import mineflayer from "mineflayer";
import pf from "mineflayer-pathfinder";
import { startServer, lingerForWatchers, evictLingering } from "./server.ts";
import { makeApi, AgentState, API_DOC, inventoryCounts } from "./api.ts";
import { chat, MalformedToolCall, type Msg, type Tool } from "./llm.ts";
import { mcData, MC_VERSION } from "./task.ts";
import { validateEnv, type EnvSpec } from "./env/spec.ts";
import { applySetup, gradeEpisode, type EpisodeRecord } from "./env/runtime.ts";
import { webSearch, readPage, fetchUrl, WEB_DOC } from "./web.ts";
import { fetchMap } from "./env/maps.ts";

const [specPath, effortArg] = process.argv.slice(2);
const effort = (effortArg ?? "high") as "off" | "low" | "high" | "xhigh";
const spec: EnvSpec = JSON.parse(readFileSync(specPath, "utf8"));
// Prevent tiny turn limits from starving the model of a complete tool call.
if (spec.agent?.turnCap > 0 && spec.agent.turnCap < 512) {
  console.warn(`[env] overriding turnCap ${spec.agent.turnCap} with 3000`);
  spec.agent.turnCap = 3000;
}
const trainingVariant = variant(spec,process.env.LLM_URL ?? "");
const problems = validateEnv(spec);
if (problems.length) throw new Error(`invalid env: ${problems.join("; ")}`);
const WATCH = process.env.WATCH !== "0";
const has = (t: string) => spec.agent.tools.includes(t as any);

function rngSeed(): number {
  if (spec.world.rngSeed !== undefined) return spec.world.rngSeed;
  let h = 0x811c9dc5;
  for (const c of spec.id) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h || 1;
}
async function freePort(from: number): Promise<number> {
  const free = (p: number, host: string) => new Promise<boolean>((ok) => { const s = createServer().once("error", () => ok(false)).once("listening", () => s.close(() => ok(true))); s.listen(p, host); });
  for (let p = from; p < from + 200; p++) if (await free(p, "0.0.0.0") && await free(p + 1000, "127.0.0.1")) return p;
  throw new Error("no free port");
}

// ---------- world
const runId = `${spec.id}-${Date.now()}`, dir = `runs/${runId}`;
mkdirSync(dir, { recursive: true });
// Supervise RL episodes outside the VM and its event loop. Scope the guard to
// this training run and its matched evaluation. Other play sessions are untouched.
if (process.env.LLM_URL?.includes("/t/mc-dppo-2-") || specPath.includes("/mc-dppo-2/paired/specs/") || specPath.includes("/mc-dppo-2-recovery/paired/specs/")) {
  const guard = spawn("/usr/bin/python3", ["src/episode_guard.py", String(process.pid), dir + "/server"],
    {stdio: ["pipe", "ignore", "inherit"]});
  guard.stdin.on("error", err => console.error("[episode guard] pipe error", err.message));
  guard.on("exit", code => console.error("[episode guard] stopped", code));
  guard.stdin.write(".");
  setInterval(() => { if (guard.stdin.writable) guard.stdin.write("."); }, 5000).unref();
}
await evictLingering();
const port = await freePort(25565);
console.log(`[env] ${spec.id}: ${spec.goal}\n[env] watch: join localhost:${port}`);
let worldFrom: string | undefined;
if (spec.world.map) {
  const m = await fetchMap(spec.world.map.url);
  console.log(`[env] map "${m.name}" (data version ${m.dataVersion ?? "?"}) from ${spec.world.map.url}`);
  worldFrom = m.dir;
}
const server = await startServer({ dir: `${dir}/server`, seed: spec.world.seed, port, rconPort: port + 1000, announce: spec.goal, rngSeed: rngSeed(),
  levelType: spec.world.type === "normal" ? "normal" : "flat", worldFrom });
const rcon = server.rcon;
const bot = mineflayer.createBot({ host: "127.0.0.1", port, username: "Agent", auth: "offline", version: MC_VERSION });
bot.loadPlugin(pf.pathfinder);
await new Promise<void>((ok, fail) => { bot.once("spawn", () => ok()); bot.once("kicked", (r) => fail(new Error(`kicked: ${r}`))); });
await new Promise((r) => setTimeout(r, 3000));
const moves = new pf.Movements(bot);
moves.infiniteLiquidDropdownDistance = false;
for (const n of ["nether_portal", "end_portal", "end_gateway"]) moves.blocksToAvoid.add(mcData.blocksByName[n].id);
bot.pathfinder.setMovements(moves);
(bot.pathfinder as any).searchRadius = 96;

const { origin, start, setupErrors } = await applySetup(spec, server, bot);
console.log(`[env] setup done: origin ${origin.x} ${origin.y} ${origin.z}, ${spec.setup.length} ops`);

// ---------- agent
const st = new AgentState();
let alive = true;
bot.on("death", () => { alive = false; });
const signal = { aborted: false };
const api = makeApi(bot, st, signal, {
  async setState(x, y, z, state) {
    const name = bot.blockAt(new (await import("vec3")).default.Vec3(x, y, z))?.name;
    if (!name || name === "air") throw new Error("nothing was placed");
    return rcon.cmd(`setblock ${x} ${y} ${z} minecraft:${name}[${state}] replace`);
  },
});
api.look();
const visited: { x: number; y: number; z: number }[] = [];
const initial = trainingVariant ? await baseline(spec,{st,visited:[bot.entity.position.floored()],answer:null,alive,start},server,bot,origin) : null;
const sampler = setInterval(() => { const p = bot.entity?.position?.floored(); if (p) visited.push({ x: p.x, y: p.y, z: p.z }); if (visited.length > 20000) visited.splice(0, 10000); }, 500);

const web = { webSearch, readPage, fetchUrl };

const isErr = (v: any) => v && typeof v === "object" && typeof v.message === "string" && "stack" in v;
const fmt = (v: unknown): string => typeof v === "string" ? v : isErr(v) ? `${(v as any).name ?? "Error"}: ${(v as any).message}` : (() => { try { return JSON.stringify(v); } catch { return String(v); } })();
const statusLine = () => { const s = api.status(); return `[hp ${s.health}/20 · food ${s.food}/20${s.air < 20 ? ` · air ${s.air}/20` : ""} · pos ${s.pos.x} ${s.pos.y} ${s.pos.z} · held ${s.held ?? "nothing"} · ${s.time}]`; };

const globals: Record<string, unknown> = {};
if (has("survival") || has("design")) Object.assign(globals, api);
if (has("web_search")) Object.assign(globals, web);
const docs = [
  has("survival") ? API_DOC : "",
  has("web_search") ? WEB_DOC : "",
].filter(Boolean).join("\n");

const tools: Tool[] = [{ type: "function", function: { name: "run_code", description: "Run JavaScript (async, top-level await allowed) with the API as globals.",
  parameters: { type: "object", properties: { code: { type: "string" } }, required: ["code"] } } }];
if (has("answer")) tools.push({ type: "function", function: { name: "answer", description: "Give your final answer; ends the episode.",
  parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } } });

// API calls the agent forgot to await: their rejection is unhandled, which would crash the whole rollout process.
// Report it in the tool result instead. Only promises returned by API calls are caught; other unhandled rejections
// still crash as before.
const late: string[] = [];
const apiPromises = new WeakMap<Promise<unknown>, string>();
// The 120 s cap is a setTimeout, which never fires if agent code loops on promises that resolve at once (e.g.
// `while (...) await lookAt(...)`): the event loop is starved. So every API call also checks the deadline itself.
let deadline = Infinity;
const guarded = Object.fromEntries(Object.entries(globals).map(([k, f]) => [k, typeof f !== "function" ? f : (...a: unknown[]) => {
  if (!signal.aborted && Date.now() > deadline) signal.aborted = true;
  if (signal.aborted) throw new Error("aborted: time limit for this run_code call");
  const r = (f as (...x: unknown[]) => unknown)(...a);
  if (r instanceof Promise) apiPromises.set(r, k);
  return r;
}]));
process.on("unhandledRejection", (e, p) => {
  const k = apiPromises.get(p);
  // Promises of the agent's own async functions come from the vm context's realm, not this one's Promise.
  const fromAgent = !(p instanceof Promise);
  if (k === undefined && !fromAgent) throw e;
  late.push(`Error in ${k !== undefined ? `${k}()` : "an async call of your code"} (not awaited): ${(e as Error)?.message ?? e}`);
});

async function runCode(code: string): Promise<string> {
  const loopError = loopDirectionError(code);
  if (loopError) return loopError + "\n" + statusLine();
  const out: string[] = late.splice(0);
  signal.aborted = false;
  deadline = Date.now() + 120_000;
  let err = "";
  let timer: NodeJS.Timeout | undefined;
  await rcon.cmd("tick unfreeze");
  try {
    const ctx = vm.createContext({ ...guarded, console: { log: (...a: unknown[]) => out.push(a.map(fmt).join(" ")) }, JSON, Math, Promise });
    const p = new vm.Script(`(async () => {\n${code}\n})()`).runInContext(ctx, { timeout: 5000 });
    await Promise.race([p, new Promise((_, fail) => { timer = setTimeout(() => { signal.aborted = true; fail(new Error("run_code stopped after 120s")); }, 120_000); })]);
  } catch (e) { err = `Error: ${(e as Error).message}`; }
  finally { clearTimeout(timer); signal.aborted = true; bot.pathfinder.setGoal(null); bot.clearControlStates(); await rcon.cmd("tick freeze"); }
  await new Promise((r) => setImmediate(r)); // let rejections of unawaited calls from this run land in `late`
  out.push(...late.splice(0));
  let text = out.join("\n");
  if (text.length > 4000) text = text.slice(0, 4000) + "\n…(cut)";
  return [text || "(no output)", err, alive ? statusLine() : "[you died]"].filter(Boolean).join("\n");
}

const system = `You are playing Minecraft ${MC_VERSION}. You act by calling tools with JavaScript.
${docs}
The world is paused while you think and runs only while your code runs.${has("answer") ? " Call answer(text) with your final answer." : " When you are done, answer without calling a tool."}`;
const messages: Msg[] = [{ role: "system", content: system }, { role: "user", content: `Goal: ${spec.goal}\n\nInventory: ${fmt(api.inventory())}\n${statusLine()}` }];

// A rollout that dies leaves a "crashed" trace instead of one that looks like it's still running.
process.prependListener("uncaughtException", (e) => {
  try { writeFileSync(`${dir}/live.json`, JSON.stringify({ env: spec.id, status: "crashed", error: String((e as Error)?.message ?? e).slice(0, 500), calls, generated, totalTokens, messages })); } catch {}
});
// Live trace for the dashboard: rewritten after every turn while the rollout runs.
const writeLive = () => writeFileSync(`${dir}/live.json`, JSON.stringify({ env: spec.id, status: "running", calls, generated, totalTokens, messages }));
let answer: string | null = null, totalTokens = 0, generated = 0, calls = 0, end = "", mustAct = false;
const BUDGET = spec.agent.budgetTokens, CAP = spec.agent.turnCap;
let malformed = 0, cutoffs = 0, forcedTurns = 0, retryAction = false;
while (true) {
  const room = BUDGET - totalTokens;
  if (room < 512) { end = "token budget"; break; }
  let res;
  const act = mustAct || room <= 2048;
  try {
    if (act) forcedTurns++;
    res = await chat(messages, act ? { tools, effort: "off", toolChoice: !retryAction && (mustAct || has("answer")) ? "required" : "auto", maxTokens: actionLimit(room, CAP) } : { tools, effort, maxTokens: Math.min(room - 1536, CAP) });
  } catch (e) {
    if (!(e instanceof MalformedToolCall)) throw e;
    // Three samples in a row had unparseable tool calls: tell the model and go on (counts as a turn).
    if (++malformed >= 3) { end = "malformed tool calls"; break; }
    console.log("[env] malformed tool call (3 samples); asking again");
    messages.push({ role: "user", content: "[env] Your last tool call could not be parsed. Call run_code again with valid JSON arguments {\"code\": \"...\"}." });
    mustAct = true;
    continue;
  }
  malformed = 0;
  mustAct = false;
  totalTokens = usedBudget(totalTokens, res.promptTokens, res.completionTokens);
  generated += res.completionTokens;
  messages.push({ role: "assistant", content: res.content || null, reasoning_content: res.reasoning || undefined, tool_calls: res.toolCalls.length ? res.toolCalls : undefined });
  if (res.content) console.log(`[say] ${res.content.slice(0, 400)}`);
  if (res.finishReason === "length" && !res.toolCalls.length) {
    cutoffs++;
    if (retryAction || BUDGET - totalTokens < 512) { end = "length cutoff"; break; }
    retryAction = act;
    if (retryAction) console.log("[env] short fallback retry after truncated action");
    mustAct = true;
    messages.push({ role: "user", content: `[env] Your turn was cut off after ${res.completionTokens} tokens without a tool call. Make one short tool call now.` });
    continue;
  }
  retryAction = false;
  if (!res.toolCalls.length) { end = "agent stopped"; break; }
  for (const tc of res.toolCalls) {
    let args: any = {};
    try { args = JSON.parse(tc.function.arguments); } catch {}
    calls++;
    if (tc.function.name === "answer") { answer = String(args.text ?? ""); console.log(`[answer] ${answer}`); messages.push({ role: "tool", tool_call_id: tc.id, content: "answer recorded" }); continue; }
    console.log(`\n[run_code #${calls}]\n${String(args.code ?? "").slice(0, 1200)}`);
    void server.showCall(calls, String(args.code ?? ""));
    const result = await runCode(String(args.code ?? ""));
    console.log(`[result] ${result.slice(0, 600)}`);
    messages.push({ role: "tool", tool_call_id: tc.id, content: result });
  }
  writeLive();
  if (answer !== null) { end = "answered"; break; }
  if (!alive) { end = "died"; break; }
}
clearInterval(sampler);

// ---------- grade
// What the world looked like at the end, for whoever inspects the rollout (authoring agents, the trace page).
const finalState = (() => {
  try {
    // Agent calls are cancelled. Observe separately so the snapshot cannot earn perception credit.
    const observer = makeApi(bot, new AgentState(), { aborted: false });
    const s = observer.status(), seen = observer.look(16) as Record<string, { count: number }>;
    return { ...s, dimension: String(bot.game.dimension), relativeToOrigin: { x: s.pos.x - origin.x, y: s.pos.y - origin.y, z: s.pos.z - origin.z },
      nearbyBlocks: Object.fromEntries(Object.entries(seen).sort((a, b) => b[1].count - a[1].count).slice(0, 20).map(([n, v]) => [n, v.count])),
      visibleEntities: observer.entities(24).slice(0, 20).map((e: any) => `${e.name}@${e.pos.x},${e.pos.y},${e.pos.z}`), everSaw: [...st.everSaw].slice(0, 60) };
  } catch (error) { console.warn("[env] final snapshot unavailable", error); return null; }
})();
const ep: EpisodeRecord = { st, visited, answer, alive, start };
// This renderer paints all wheat as mature. For the hard branch use the actual 25 plot counts.
const countWheat = spec.id === "replant-wheat-field" && specPath.includes("/mc-dppo-2-hard/specs/") && !!trainingVariant;
const scoringSpec = countWheat ? {...spec, grading: {...spec.grading, terms: spec.grading.terms.slice(0,1)}} : spec;
const g = await gradeEpisode(scoringSpec, ep, server, bot, origin, dir);
const trainingAudit = initial ? await audit(scoringSpec,initial,g,server,bot,origin) : undefined;
if(trainingAudit) console.log("[train] audit", JSON.stringify(trainingAudit));
for (const r of g.results) console.log(`[grade] ${r.term.kind} (w ${r.term.weight}): ${r.score.toFixed(2)} · ${r.note}`);
console.log(`\n[env] ${end} · R = ${g.R.toFixed(2)} (terms ${g.base.toFixed(2)} × health ${Math.round(g.health)}/20) · ${calls} calls · ${generated} generated tokens`);
await server.say(`episode over: ${end} · R ${g.R.toFixed(2)}`, "gold");
writeFileSync(`${dir}/trajectory.json`, JSON.stringify({ summary: { trainingVariant:trainingVariant ?? undefined, trainingAudit, runId, env: spec.id, end, R: g.R, base: g.base, health: g.health, calls, generated, totalTokens, cutoffs, forcedTurns, actionLimitTokens: 1024,
  grades: g.results.map((r) => ({ kind: r.term.kind, weight: r.term.weight, score: r.score, note: r.note })), finalInventory: Object.fromEntries(inventoryCounts(bot)), finalState, origin, setupErrors }, spec, messages }, null, 2));
console.log(`[env] saved ${dir}/trajectory.json`);
if (WATCH) await lingerForWatchers(server, 120);
bot.quit();
await server.stop();
process.exit(0);
