// Env authoring by the model, in code mode: it writes JS against the builder API (src/env/builder.ts) and saves specs.
// Usage:
//   node src/author.ts ideate [count=3]            new envs, favouring families with few envs
//   node src/author.ts split <env.json>            split a too-hard env into sub-envs (or say it can't be split)
//   node src/author.ts trace <summary.txt> [count=6]  extract envs from a summary of an agent's long-horizon trace
//   node src/author.ts revise                       revise envs sent back from the dashboard (envs/revise-queue.jsonl)
//   node src/author.ts harden <env.json>            harder variants of a saturated env
//   node src/author.ts ease <env.json>              an easier variant of a too-hard env (model issue, can't be split)
//   node src/author.ts fix <env.json>               fix an invalid env or a diagnosed task issue in place (FIX_NOTE=diagnosis)
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import vm from "node:vm";
import { chat, extractJson, MalformedToolCall, type Msg, type Tool } from "./llm.ts";
import { newEnv, AUTHOR_DOC } from "./env/builder.ts";
import { validateEnv, type EnvSpec } from "./env/spec.ts";
import { MC_VERSION } from "./task.ts";
import { reachable } from "./feasibility.ts";
import { webSearch, readPage, fetchUrl, WEB_DOC } from "./web.ts";
import { searchGrabcraft } from "./schematic.ts";
import { fetchMap } from "./env/maps.ts";
import { rollouts, readTrace, searchTraces, finalState, TRACES_DOC } from "./env/traces.ts";

/** Item terms whose item looks unobtainable from the start (coarse overworld tech model): warnings, not rejections. */
function warnings(spec: EnvSpec): string[] {
  const r = reachable([...spec.player.inventory.map((i) => i.item), ...spec.setup.flatMap((s: any) => s.op === "container" ? s.items.map((i: any) => i.item) : [])]);
  return spec.grading.terms.flatMap((t: any) => (t.kind === "has_item" || t.kind === "ever_had") && !r.has(t.item)
    ? [`${t.item} looks unobtainable from this start (e.g. ores need Silk Touch, Nether items need the Nether): check the item id`] : []);
}

const [mode = "ideate", arg, countArg] = process.argv.slice(2);
const effort = (process.env.EFFORT ?? "high") as "off" | "low" | "high" | "xhigh";
// Authoring budget (whole context: prompt + reads + reasoning). 32k ran out mid-design on split/fix/revise at effort high.
const BUDGET = Number(process.env.BUDGET ?? 64000), CAP = Number(process.env.TURN_CAP ?? 6000);
const OUT = "envs/generated";
mkdirSync(OUT, { recursive: true });

const envDirs = ["envs/examples", "envs/canonical", OUT].filter(existsSync);
const allEnvs = (): EnvSpec[] => envDirs.flatMap((d) => readdirSync(d).filter((f) => !f.startsWith(".") && f.endsWith(".json")).map((f) => JSON.parse(readFileSync(`${d}/${f}`, "utf8"))));
const library = () => readdirSync("schematics").filter((f) => !f.startsWith(".") && f.endsWith(".json")).map((f) => { const j = JSON.parse(readFileSync(`schematics/${f}`, "utf8")); return { name: j.name, size: j.size, description: j.description }; });
let rejected: { id: string; reason: string }[] = [];
try { rejected = JSON.parse(readFileSync("envs/rejected.json", "utf8")); } catch {}

const saved: string[] = [];
let target: string | null = null; // fix / revise: the only id a session may save (probe envs must not land in the pool)
let parentId: string | null = null; // split / harden / ease: every saved env must be a variant of this env
const authorApi = {
  newEnv,
  /** Validate and save; returns "saved <id>" or the list of problems (nothing is saved then). */
  save(env: ReturnType<typeof newEnv>) {
    // Passing validate()'s result (an array of problems) used to throw a bare "env.spec is not a function".
    if (typeof (env as any)?.spec !== "function") return { saved: false, problems: [`save() takes the env builder from newEnv(...), not ${Array.isArray(env) ? "the problems array that .validate() returns" : typeof env}: call env.validate() separately, then save(env)`] };
    const spec = env.spec();
    const problems = validateEnv(spec);
    if (parentId && spec.parent !== parentId) problems.push(`envs saved here are variants of "${parentId}": set .parent("${parentId}"); test ideas without save(), never save probe envs`);
    if (target && spec.id !== target) problems.push(`this session may only save the env it is fixing, id "${target}"; test ideas without save()`);
    if (mode !== "revise" && mode !== "fix" && allEnvs().some((e) => e.id === spec.id) && !saved.includes(spec.id)) problems.push(`id ${spec.id} already exists`);
    if (problems.length) return { saved: false, problems };
    spec.provenance = { source: "generated", author: `qwen4/${mode}`, review: "unscored" };
    const existing = envDirs.map((d) => `${d}/${spec.id}.json`).find(existsSync);
    writeFileSync((mode === "revise" || mode === "fix") && existing ? existing : `${OUT}/${spec.id}.json`, JSON.stringify(spec, null, 2));
    if (!saved.includes(spec.id)) saved.push(spec.id);
    const w = warnings(spec);
    return w.length ? { saved: true, id: spec.id, warnings: w, hint: "fix and save again under the same id if these are mistakes" } : { saved: true, id: spec.id };
  },
  listEnvs() { return allEnvs().map((e) => ({ id: e.id, family: e.family, goal: e.goal })); },
  readEnv(id: string) { return allEnvs().find((e) => e.id === id) ?? null; },
  library,
  webSearch, readPage, fetchUrl,
  rollouts, readTrace, searchTraces, finalState,
  /** Download and check a world save zip: {name, dataVersion} or an error saying why it can't be used. */
  async checkMap(url: string) { const m = await fetchMap(url); return { ok: true, name: m.name, dataVersion: m.dataVersion }; },
  async searchSchematics(query: string) { return (await searchGrabcraft(query, 10)).map((h) => ({ title: h.title, url: h.url, blocks: h.blocks })); },
};

const counts = new Map<string, number>();
for (const e of allEnvs()) counts.set(e.family, (counts.get(e.family) ?? 0) + 1);
const context = `Existing envs by family: ${[...counts].map(([f, n]) => `${f} ${n}`).join(", ")}.
Verified schematics (for .schematic setup and blockPattern/judge references): ${library().map((l) => `${l.name} ${l.size.join("x")}`).join(", ")}.${rejected.length ? `\nRejected before (don't repeat): ${rejected.map((r) => `${r.id}: ${r.reason}`).join("; ")}` : ""}`;

const system = `You create training environments for a Minecraft ${MC_VERSION} agent. The agent plays survival by writing JavaScript against a game API: it perceives only what it can see, walks, digs, places, crafts from its recipe book, smelts, fights, eats; optional tools are web_search (minecraft.wiki) and answer (final text answer). One episode is about 32k tokens (roughly 15-40 tool calls).
You act only by calling run_code with JavaScript. Build each env with the authoring API and save it with save(env).
${AUTHOR_DOC}
Also: save(env) → {saved, id} or {saved: false, problems}   listEnvs()   readEnv(id)   library()   console.log(...)
${TRACES_DOC}
${WEB_DOC}   await searchSchematics(query) → GrabCraft builds   await checkMap(zipUrl) → verify a downloadable world for .world({map: {url}})
Use the web to check mechanics (drops, recipes, mob behaviour, advancement ids) and to find ideas.
Each run_code runs in its own function scope: to use something in a later call, assign it to globalThis (globalThis.e = e).
Example:
  const e = newEnv("milk-a-cow", "animals", "Fill a bucket with milk.").world({type: "flat", seed: "11"}).summon("cow", [3, 0, 0]).give("bucket").hasItem("milk_bucket", 1, 1);
  console.log(save(e));
When you are done, reply without calling a tool.`;

const tools: Tool[] = [{ type: "function", function: { name: "run_code", description: "Run JavaScript with the authoring API as globals.",
  parameters: { type: "object", properties: { code: { type: "string" } }, required: ["code"] } } }];
const isErr = (v: any) => v && typeof v === "object" && typeof v.message === "string" && "stack" in v;
const fmt = (v: unknown): string => typeof v === "string" ? v : isErr(v) ? `Error: ${(v as any).message}` : (() => { try { return JSON.stringify(v); } catch { return String(v); } })();
const logs: { task: string; saved: string[]; messages: Msg[] }[] = [];
let generated = 0, calls = 0;

/** One authoring conversation; returns the ids it saved. */
async function session(task: string, budget: number): Promise<string[]> {
  const before = saved.length;
  const messages: Msg[] = [{ role: "system", content: system }, { role: "user", content: `${context}\n\n${task}` }];
  let total = 0, mustAct = false;
  // One context per session: values assigned to globalThis survive between run_code calls.
  const out: string[] = [];
  const ctx = vm.createContext({ ...authorApi, console: { log: (...a: unknown[]) => out.push(a.map(fmt).join(" ")) }, JSON, Math });
  while (true) {
    const room = budget - total;
    if (room < 512) break;
    let res;
    try {
      res = await chat(messages, mustAct ? { tools, effort: "off", toolChoice: "required", maxTokens: Math.min(room, CAP) } : { tools, effort, maxTokens: Math.min(room, CAP) });
    } catch (e) {
      if (!(e instanceof MalformedToolCall)) throw e;
      messages.push({ role: "user", content: "[env] Your last tool call could not be parsed. Call run_code again with valid JSON arguments {\"code\": \"...\"}." });
      mustAct = true;
      continue;
    }
    mustAct = false;
    total = res.promptTokens + res.completionTokens; generated += res.completionTokens;
    messages.push({ role: "assistant", content: res.content || null, reasoning_content: res.reasoning || undefined, tool_calls: res.toolCalls.length ? res.toolCalls : undefined });
    if (res.content) console.log(`[say] ${res.content.slice(0, 400)}`);
    if (res.finishReason === "length" && !res.toolCalls.length && budget - total >= 512) {
      mustAct = true;
      messages.push({ role: "user", content: `[env] Your turn was cut off at ${CAP} tokens without a tool call. Act now with run_code.` });
      continue;
    }
    if (!res.toolCalls.length) break;
    for (const tc of res.toolCalls) {
      let code = "";
      try { code = JSON.parse(tc.function.arguments).code ?? ""; } catch {}
      calls++;
      out.length = 0;
      let err = "";
      if (!code.trim()) err = `Error: run_code needs arguments {"code": "<JavaScript>"}; got ${tc.function.arguments.slice(0, 200)}`;
      else try {
        await new vm.Script(`(async () => {\n${code}\n})()`).runInContext(ctx, { timeout: 5000 });
      } catch (e) { err = `Error: ${(e as Error).message}`; }
      // qwen can't see its budget: three fix sessions in a row spent it all on traces and thinking without ever calling save().
      const low = total > 0.7 * budget && saved.length === before
        ? `[budget: ${total} of ${budget} tokens used and nothing saved yet. Stop investigating and save() your env in the next call.]` : "";
      const result = [out.join("\n").slice(0, 4000) || "(no output)", err, `[saved so far: ${saved.join(", ") || "none"}]`, low].filter(Boolean).join("\n");
      console.log(`\n[run_code #${calls}]\n${code.slice(0, 1500)}\n[result] ${result.slice(0, 600)}`);
      messages.push({ role: "tool", tool_call_id: tc.id, content: result });
    }
  }
  const mine = saved.slice(before);
  logs.push({ task, saved: mine, messages });
  return mine;
}

/** Ask for a plan of candidate envs as JSON (cheap, no tools). */
async function plan(material: string, n: number): Promise<{ id: string; family: string; skill: string; description: string }[]> {
  const r = await chat([{ role: "user", content: `${context}\n\nYou design RL training environments for a Minecraft ${MC_VERSION} agent (survival via a JS game API; ~32k tokens per episode). From the material below, list ${n} self-contained envs that train the skills involved, especially where the agent failed or struggled. The material comes from a different agent harness: don't copy its tool names, operator or other players into the envs. Prefer simple, clean start states (a kit, a few placed blocks or a library schematic, a few mobs) over elaborate half-built machines. Each: a kebab-case id, a family, the skill, and a one-paragraph description of the start state (world, inventory, nearby blocks/mobs) and how success is checked (items, entities in a region, advancements, blocks placed, chest contents, a final answer...). Avoid duplicating existing envs. Answer with only a JSON array of {id, family, skill, description}.\n\n${material}` }],
    { effort: "low", maxTokens: 12000 });
  const j = extractJson(r.content || r.reasoning);
  generated += r.completionTokens;
  return Array.isArray(j) ? (j as any[]).slice(0, n) : [];
}

const t0 = Date.now();
const count = Number(countArg ?? (mode === "trace" ? 6 : 3));
if (mode === "ideate") {
  for (let k = 0; k < count; k++) await session(`Create one new env, preferably in a family with few envs or a new family. Save it as soon as it validates.`, BUDGET);
} else if (mode === "split") {
  const parent: EnvSpec = JSON.parse(readFileSync(arg, "utf8"));
  parentId = parent.id;
  await session(`This env is too hard for the current agent (pass rate ≈ 0):\n${JSON.stringify(parent)}\n\nFirst look at its rollouts (rollouts("${parent.id}"), readTrace, searchTraces, finalState) to see where the agent got stuck; split around those points.\n\nSplit it into 2-5 smaller sub-envs that each train one part of it (call .parent("${parent.id}") on each), with start states that skip the parts before (e.g. give the items an earlier step would produce). Save each as soon as it validates. If it genuinely can't be split, save nothing and say "cannot split" with the reason.`, BUDGET);
} else if (mode === "trace") {
  const candidates = await plan(`Material: what an agent did and where it failed during a long survival session.\n\n${readFileSync(arg, "utf8").slice(0, 20000)}`, count);
  console.log(`[author] plan: ${candidates.map((c) => c.id).join(", ")}`);
  for (const c of candidates) {
    const ids = await session(`Create exactly this env (id "${c.id}", family "${c.family}") and save it as soon as it validates.\nSkill: ${c.skill}\n${c.description}`, BUDGET);
    console.log(`[author] ${c.id}: ${ids.length ? "saved " + ids.join(", ") : "NOT saved"}`);
  }
} else if (mode === "harden") {
  // A saturated env (the policy passes it nearly always): make harder variants instead of discarding it.
  const parent: EnvSpec = JSON.parse(readFileSync(arg, "utf8"));
  parentId = parent.id;
  let sc: any = null;
  try { sc = JSON.parse(readFileSync(`envs/scores/${parent.id}.json`, "utf8")); } catch {}
  await session(`The current agent passes this env almost always${sc ? ` (pass rate ${Math.round(sc.passRate * 100)}% over ${sc.k} rollouts, mean R ${sc.meanR.toFixed(2)})` : ""}, so it no longer teaches anything:\n${JSON.stringify(parent)}\n\nFirst look at how it solves it (rollouts("${parent.id}"), readTrace, finalState): what made it easy, which shortcuts or kit items it relied on.\n\nCreate three harder variants, one per axis (call .parent("${parent.id}") on each, give each a new id ending in -harder-start, -harder-goal, -harder-task):
1. harder starting conditions: less or no kit, low health or food, night, hostile mobs or bad terrain around the start;
2. harder goal: bigger amounts, a later tech tier, stricter grading (e.g. more in the region, within fewer ticks);
3. harder task: more steps or a hazard on the way, or combined with a neighbouring skill.
Change only that axis in each, keep every requirement checkable by grading terms, and save each as soon as it validates.`, BUDGET);
} else if (mode === "ease") {
  // A too-hard env the agent can't do (model issue) that couldn't be split: an easier variant along one knob.
  const parent: EnvSpec = JSON.parse(readFileSync(arg, "utf8"));
  parentId = parent.id;
  await session(`The agent fails this env almost always, and the env and its grading are fine (model issue):\n${JSON.stringify(parent)}\n${parent.provenance?.notes ? `Diagnosis: ${parent.provenance.notes}\n` : ""}\nFirst look at where it fails (rollouts("${parent.id}"), readTrace, searchTraces, finalState). Then create one easier variant (call .parent("${parent.id}"), new id ending in -easier) that removes the main obstacle along one knob: a bigger starting kit (give what an earlier step would produce), a closer or safer start, smaller targets, more budget, or partial-credit milestones on the way. Keep the same skill. Save it as soon as it validates.`, BUDGET);
} else if (mode === "fix") {
  // An env that fails validation or was diagnosed with a task issue: fix it in place (same id).
  const spec: EnvSpec = JSON.parse(readFileSync(arg, "utf8"));
  target = spec.id;
  const problems = validateEnv(spec);
  const note = process.env.FIX_NOTE ?? "";
  const recent = rollouts(spec.id).filter((r) => !r.running).slice(-6);
  const stuck = searchTraces("can.?t find|cannot find|where (is|are|should)|not specified|no (marker|sign)|doesn.?t exist|impossible|unclear|confus|missing|not there", spec.id, 400)
    .filter((h) => h.role === "agent").slice(-8);
  const evidence = recent.length ? `Recent rollouts:\n${recent.map((r) => `- ${r.run}: R ${r.R?.toFixed?.(2) ?? "?"}, ${r.end}, ${r.calls} calls; ${r.grades.join("; ")}`).join("\n")}\n${stuck.length ? `Where the agent got stuck or confused (its own thinking):\n${stuck.map((h) => `- ${h.run} turn ${h.n}: ${h.snippet.replace(/\s+/g, " ").slice(0, 260)}`).join("\n")}\n` : ""}\n` : "";
  await session(`This env needs fixing:\n${JSON.stringify(spec)}\n\n${problems.length ? `Validation errors:\n- ${problems.join("\n- ")}\n\n` : ""}${note ? `Diagnosis from its rollouts: ${note}\n\n` : ""}${evidence}Start from these failed rollouts: read the traces where the agent got stuck (rollouts("${spec.id}"), readTrace, searchTraces, finalState). ${/^grader issue/.test(note) ? "This is a grading problem: fix the grading terms (what they check, counts, regions, weights, combine) so they measure exactly the goal; change the world only if the grading can't work otherwise." : /^environment issue/.test(note) ? "This is an environment problem: fix the world, setup or start state so the goal is achievable as described; keep the grading unless it depends on the broken part." : ""} The fixed env must be valid, grade every requirement in the goal, have a setup that survives (e.g. crops need farmland), and give a do-nothing agent 0. Keep its idea. Save it under the same id "${spec.id}".`, BUDGET);
  console.log(`[author] fix ${spec.id}: ${saved.includes(spec.id) ? "saved" : "NOT saved"}`);
} else if (mode === "revise") {
  // Envs sent back from the dashboard with feedback: revise each and save it under the same id (review → pending).
  const queue = existsSync("envs/revise-queue.jsonl") ? readFileSync("envs/revise-queue.jsonl", "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  for (const q of queue) {
    const spec: EnvSpec = JSON.parse(readFileSync(q.file, "utf8"));
    target = spec.id;
    const ids = await session(`A human reviewer sent this env back:\n${JSON.stringify(spec)}\n\nFeedback: ${q.feedback}\n\nIf it has rollouts, check them (rollouts("${spec.id}"), readTrace, finalState) for what went wrong. Revise it to address the feedback and save it under the same id "${spec.id}".`, BUDGET);
    console.log(`[author] revise ${spec.id}: ${ids.includes(spec.id) ? "saved" : "NOT saved"}`);
  }
  // Keep what wasn't revised (the human's feedback isn't lost); the dashboard retries it only after the queue changes.
  writeFileSync("envs/revise-queue.jsonl", queue.filter((q) => !saved.includes(q.id)).map((q) => JSON.stringify(q) + "\n").join(""));
} else throw new Error(`unknown mode ${mode}`);

const end = "done";
console.log(`\n[author] ${mode}: ${end} · saved ${saved.length}: ${saved.join(", ")} · ${calls} calls · ${generated} tokens · ${((Date.now() - t0) / 1000).toFixed(0)}s`);
writeFileSync(`${OUT}/.log-${mode}-${Date.now()}.json`, JSON.stringify({ mode, arg, saved, sessions: logs }, null, 2));
