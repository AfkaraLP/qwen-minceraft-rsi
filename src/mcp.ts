// MCP server (stdio) so Claude Code can take part in the env loop: read the framework guide, browse and validate envs,
// author new ones (builder JS or raw spec), render them, run rollouts, and work through the review feedback queue.
// Reviews themselves stay with the human in the dashboard. Every action is reported to the dashboard live.
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

process.chdir(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const { newEnv, AUTHOR_DOC } = await import("./env/builder.ts");
const { validateEnv } = await import("./env/spec.ts");
const { renderIso } = await import("./render.ts");
const { loadSchematic } = await import("./env/runtime.ts");

const DASHBOARD = process.env.DASHBOARD_URL ?? "http://127.0.0.1:8766";
const OUT = "envs/generated";
const DIRS = ["envs/canonical", "envs/examples", OUT];

/** Tell the dashboard (if it's running) what Claude just did. */
function report(kind: string, detail: Record<string, unknown>) {
  fetch(`${DASHBOARD}/api/event`, { method: "POST", body: JSON.stringify({ who: "claude", kind, ...detail }) }).catch(() => {});
}
const allEnvs = () => DIRS.filter(existsSync).flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".json") && !f.startsWith("."))
  .flatMap((f) => { try { return [{ spec: JSON.parse(readFileSync(`${d}/${f}`, "utf8")), file: `${d}/${f}` }]; } catch { return []; } }));
const find = (id: string) => allEnvs().find((e) => e.spec.id === id);
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const json = (v: unknown) => text(JSON.stringify(v, null, 2));

function save(spec: any, revise = false) {
  const problems = validateEnv(spec);
  const existing = find(spec.id);
  if (existing && !revise) problems.push(`id ${spec.id} already exists in ${existing.file} (pass revise: true to overwrite it)`);
  if (problems.length) return { saved: false, problems };
  spec.provenance = { source: "generated", author: "claude", review: "unscored", ...(spec.provenance?.notes ? { notes: spec.provenance.notes } : {}) };
  mkdirSync(OUT, { recursive: true });
  const file = revise && existing ? existing.file : `${OUT}/${spec.id}.json`;
  writeFileSync(file, JSON.stringify(spec, null, 2));
  if (revise && existsSync("envs/revise-queue.jsonl")) // handled: drop it from the send-back queue
    writeFileSync("envs/revise-queue.jsonl", readFileSync("envs/revise-queue.jsonl", "utf8").split("\n").filter((l) => l.trim() && JSON.parse(l).id !== spec.id).map((l) => l + "\n").join(""));
  report(revise ? "revised" : "saved", { id: spec.id, file });
  return { saved: true, id: spec.id, file, dashboard: `${DASHBOARD}/#${spec.id}` };
}

const server = new McpServer({ name: "minecraft-env", version: "0.1.0" });

server.registerTool("guide", {
  description: "Start here. The env authoring API, the rules for good envs, existing env families, the verified schematic library, and reasons past envs were rejected.",
  inputSchema: {},
}, async () => {
  const families = new Map<string, number>();
  for (const e of allEnvs()) families.set(e.spec.family, (families.get(e.spec.family) ?? 0) + 1);
  let rejected: any[] = [];
  try { rejected = JSON.parse(readFileSync("envs/rejected.json", "utf8")); } catch {}
  const library = readdirSync("schematics").filter((f) => f.endsWith(".json")).map((f) => { const j = JSON.parse(readFileSync(`schematics/${f}`, "utf8")); return `${j.name} (${j.size.join("x")}): ${j.description}`; });
  report("guide", {});
  return text(`Minecraft 26.1 RL env framework. The agent plays survival by writing JS against a game API (perceives only what it sees; walk, dig, place, craft from its recipe book, smelt, fight, eat), optionally web_search and answer tools. ~32k tokens per episode (15-40 tool calls).

${AUTHOR_DOC}

Save with save_env (builder JS ending in an env, or a raw spec). Envs land in ${OUT}/ as "unscored"; the dashboard scores them with rollouts, and only envs with a good signal ("pending") go to the human for review (${DASHBOARD}).

Families: ${[...families].map(([f, n]) => `${f} ${n}`).join(", ")}
Library: ${library.join(" | ")}
Rejected before: ${rejected.map((r) => `${r.id}: ${r.reason}`).join("; ") || "none"}`);
});

server.registerTool("list_envs", {
  description: "List envs with family, review status and goal. Optional filters.",
  inputSchema: { family: z.string().optional(), review: z.enum(["unscored", "pending", "saturated", "too_hard", "approved", "rejected", "sent_back"]).optional() },
}, async ({ family, review }) => json(allEnvs().filter((e) => (!family || e.spec.family === family) && (!review || (e.spec.provenance?.review ?? "unscored") === review))
  .map((e) => ({ id: e.spec.id, family: e.spec.family, review: e.spec.provenance?.review, author: e.spec.provenance?.author, goal: e.spec.goal }))));

server.registerTool("read_env", { description: "Full spec of an env.", inputSchema: { id: z.string() } },
  async ({ id }) => { const e = find(id); return e ? json({ file: e.file, spec: e.spec, problems: validateEnv(e.spec) }) : text(`no env ${id}`); });

server.registerTool("validate_env", {
  description: "Validate builder JS (the last expression or a returned value must be an env builder) or a raw spec JSON without saving.",
  inputSchema: { code: z.string().optional(), spec: z.any().optional() },
}, async ({ code, spec }) => {
  const s = code ? runBuilder(code).spec() : spec;
  return json({ problems: validateEnv(s), spec: s });
});

function runBuilder(code: string) {
  const ctx = vm.createContext({ newEnv, JSON, Math });
  const out = new vm.Script(`(() => {\n${code.trim().startsWith("return") || /\breturn\b/.test(code) ? code : `return (${code.trim().replace(/;$/, "")})`}\n})()`).runInContext(ctx, { timeout: 5000 });
  if (!out || typeof out.spec !== "function") throw new Error("the code must evaluate to (or return) an env builder, e.g. newEnv(...).world(...).hasItem(...)");
  return out;
}

server.registerTool("save_env", {
  description: "Create an env from builder JS (e.g. `return newEnv(\"milk-a-cow\", \"animals\", \"Fill a bucket with milk.\").world({type: \"flat\", seed: \"11\"}).summon(\"cow\", [3,0,0]).give(\"bucket\").hasItem(\"milk_bucket\")`) or a raw spec. Validates first; returns problems instead of saving if invalid. revise: true overwrites an existing env of the same id (for send-backs).",
  inputSchema: { code: z.string().optional(), spec: z.any().optional(), revise: z.boolean().optional() },
}, async ({ code, spec, revise }) => {
  try { return json(save(code ? runBuilder(code).spec() : spec, !!revise)); }
  catch (e) { return text(`Error: ${(e as Error).message}`); }
});

server.registerTool("render_env", {
  description: "Isometric renders (real 26.1 textures, two views) of an env's setup site and of any target build it is graded against.",
  inputSchema: { id: z.string() },
}, async ({ id }) => {
  const e = find(id);
  if (!e) return text(`no env ${id}`);
  const r = await fetch(`${DASHBOARD}/render/${id}.png`).catch(() => null);
  const images: { type: "image"; data: string; mimeType: string }[] = [];
  if (r?.ok) images.push({ type: "image", data: Buffer.from(await r.arrayBuffer()).toString("base64"), mimeType: "image/png" });
  for (const t of e.spec.grading.terms) if (t.kind === "block_pattern") {
    const s = loadSchematic(t.schematic);
    images.push({ type: "image", data: renderIso(s.blocks.map(([x, y, z, st]: any) => [x, y, z, st.split("[")[0]])).toString("base64"), mimeType: "image/png" });
  }
  report("rendered", { id });
  return { content: [{ type: "text" as const, text: images.length ? `${images.length} render(s) of ${id}${r?.ok ? "" : " (site render needs the dashboard running)"}` : "nothing to render (no setup, no target build)" }, ...images] };
});

server.registerTool("run_env", {
  description: "Start a rollout of an env with the policy model (Minecraft server + agent; takes minutes). Returns the run id; check it with get_run. Watch it live by joining localhost:25565.",
  inputSchema: { id: z.string(), effort: z.enum(["off", "low", "high", "xhigh"]).optional() },
}, async ({ id, effort }) => {
  const e = find(id);
  if (!e) return text(`no env ${id}`);
  const log = `runs/.mcp-${id}-${Date.now()}.log`;
  mkdirSync("runs", { recursive: true });
  const p = spawn("bash", ["-c", `exec nix shell nixpkgs#nodejs_22 nixpkgs#jdk25_headless -c node src/run.ts ${JSON.stringify(e.file)} ${effort ?? "high"} > ${JSON.stringify(log)} 2>&1`], { detached: true, stdio: "ignore" });
  p.unref();
  report("run_started", { id, log });
  return json({ started: true, id, log, note: "get_run(id) shows the latest finished rollout; the log shows progress" });
});

server.registerTool("get_run", {
  description: "Latest rollouts of an env: end reason, reward, per-term grades (and the tail of a running rollout's log).",
  inputSchema: { id: z.string() },
}, async ({ id }) => {
  const runs = existsSync("runs") ? readdirSync("runs").filter((d) => d.startsWith(`${id}-`) && existsSync(`runs/${d}/trajectory.json`)).sort().slice(-3)
    .map((d) => ({ run: d, ...JSON.parse(readFileSync(`runs/${d}/trajectory.json`, "utf8")).summary })) : [];
  const logs = existsSync("runs") ? readdirSync("runs").filter((f) => f.startsWith(`.mcp-${id}-`)).sort() : [];
  const tail = logs.length ? readFileSync(`runs/${logs[logs.length - 1]}`, "utf8").split("\n").filter((l) => /^\[(env|grade|answer)\]/.test(l)).slice(-12) : [];
  return json({ finished: runs, latestLog: tail });
});

server.registerTool("check_map", {
  description: "Download and check a Java Edition world save (direct .zip URL) for use as a start world with .world({map: {url}}): returns its name and data version, or why it can't be used (not a world, newer than 26.1).",
  inputSchema: { url: z.string() },
}, async ({ url }) => {
  try { const { fetchMap } = await import("./env/maps.ts"); const m = await fetchMap(url); return json({ ok: true, name: m.name, dataVersion: m.dataVersion }); }
  catch (e) { return text(`Error: ${(e as Error).message}`); }
});

server.registerTool("rollouts", { description: "Rollouts of an env: run ids, R, how they ended, call counts, per-term grades.", inputSchema: { id: z.string() } },
  async ({ id }) => { const { rollouts } = await import("./env/traces.ts"); return json(rollouts(id)); });
server.registerTool("read_trace", {
  description: "Turns of a rollout (by message index; thinking, code, results, truncated). Page with from/to.",
  inputSchema: { run: z.string(), from: z.number().optional(), to: z.number().optional() },
}, async ({ run, from, to }) => { const { readTrace } = await import("./env/traces.ts"); try { return json(readTrace(run, from ?? 0, to ?? (from ?? 0) + 12)); } catch (e) { return text(`Error: ${(e as Error).message}`); } });
server.registerTool("search_traces", {
  description: "Regex search over rollout traces (code, results, thinking), optionally for one env: where did agents hit an error, use an item, etc.",
  inputSchema: { query: z.string(), id: z.string().optional() },
}, async ({ query, id }) => { const { searchTraces } = await import("./env/traces.ts"); return json(searchTraces(query, id)); });
server.registerTool("final_state", {
  description: "How a rollout ended: position (also relative to the site origin), health, food, inventory, nearby blocks and mobs, what it saw, grade notes. Judge renders are returned as images.",
  inputSchema: { run: z.string() },
}, async ({ run }) => {
  const { finalState } = await import("./env/traces.ts");
  try {
    const st = finalState(run), d = `runs/${run.replace(/[^a-zA-Z0-9_.-]/g, "")}`;
    const imgs = existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".png")).map((f) => ({ type: "image" as const, data: readFileSync(`${d}/${f}`).toString("base64"), mimeType: "image/png" })) : [];
    return { content: [{ type: "text" as const, text: JSON.stringify(st, null, 2) }, ...imgs] };
  } catch (e) { return text(`Error: ${(e as Error).message}`); }
});

server.registerTool("revise_queue", {
  description: "Envs the human sent back from the dashboard, with their feedback. Revise each with save_env(..., revise: true).",
  inputSchema: {},
}, async () => {
  const q = existsSync("envs/revise-queue.jsonl") ? readFileSync("envs/revise-queue.jsonl", "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return json(q.map((x: any) => ({ ...x, spec: find(x.id)?.spec })));
});

await server.connect(new StdioServerTransport());
