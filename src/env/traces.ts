// Read access to rollouts for the authoring agents (qwen's author.ts, Claude's MCP): what happened, where it went
// wrong, and the final state, so splitting / hardening / revising an env is based on evidence.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";

type Run = { run: string; file: string };
function runsOf(envId?: string): Run[] {
  if (!existsSync("runs")) return [];
  return readdirSync("runs").filter((d) => !d.startsWith(".") && !d.startsWith("_") && (!envId || d.startsWith(`${envId}-`)))
    .flatMap((d) => existsSync(`runs/${d}/trajectory.json`) ? [{ run: d, file: `runs/${d}/trajectory.json` }] : existsSync(`runs/${d}/live.json`) ? [{ run: d, file: `runs/${d}/live.json` }] : [])
    .sort((a, b) => a.run.localeCompare(b.run));
}
const load = (r: Run) => JSON.parse(readFileSync(r.file, "utf8"));
const messagesOf = (t: any) => t.messages ?? [...(t.designMessages ?? []), ...(t.buildMessages ?? [])];

/** Rollouts of an env, newest last: R, end, calls, per-term grades. */
export function rollouts(envId: string) {
  return runsOf(envId).map((r) => {
    const t = load(r), s = t.summary ?? {};
    const live = r.file.endsWith("live.json"), stale = live && Date.now() - statSync(r.file).mtimeMs > 15 * 60_000, crashed = live && t.status === "crashed";
    return { run: r.run, running: live && !stale && !crashed, R: s.R, end: s.end ?? (crashed ? `crashed: ${t.error}` : stale ? "aborted" : "running"), calls: s.calls ?? t.calls, who: s.who ?? "agent",
      grades: (s.grades ?? []).map((g: any) => `${g.kind} ${g.score?.toFixed?.(2)} (${g.note})`) };
  });
}

/** Turns from..to (by message index, system prompt skipped): thinking, code, results, each truncated. */
export function readTrace(run: string, from = 0, to = from + 12) {
  const r = runsOf().find((x) => x.run === run);
  if (!r) throw new Error(`no rollout ${run}`);
  const msgs = messagesOf(load(r)).filter((m: any) => m.role !== "system");
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + `…(+${s.length - n})` : s);
  return {
    run, total: msgs.length, from, to: Math.min(to, msgs.length),
    turns: msgs.slice(from, to).map((m: any, i: number) => {
      const n = from + i;
      if (m.role === "assistant") return { n, role: "agent", thinking: m.reasoning_content ? cut(m.reasoning_content, 600) : undefined, say: m.content || undefined,
        code: (m.tool_calls ?? []).map((tc: any) => { try { const a = JSON.parse(tc.function.arguments); return cut(a.code ?? a.text ?? "", 1500); } catch { return cut(tc.function.arguments, 1500); } }) };
      return { n, role: m.role === "tool" ? "result" : "env", text: cut(typeof m.content === "string" ? m.content : JSON.stringify(m.content), 1500) };
    }),
  };
}

/** Regex search over traces (code, results, thinking): [{run, n, role, snippet}]. */
export function searchTraces(query: string, envId?: string, limit = 30) {
  const re = new RegExp(query, "i"), hits: any[] = [];
  for (const r of runsOf(envId)) {
    const msgs = messagesOf(load(r)).filter((m: any) => m.role !== "system");
    msgs.forEach((m: any, n: number) => {
      const texts = m.role === "assistant" ? [m.reasoning_content ?? "", m.content ?? "", ...(m.tool_calls ?? []).map((tc: any) => tc.function.arguments)] : [typeof m.content === "string" ? m.content : JSON.stringify(m.content)];
      for (const t of texts) {
        const i = t.search(re);
        if (i >= 0 && hits.length < limit) { hits.push({ run: r.run, n, role: m.role === "assistant" ? "agent" : m.role === "tool" ? "result" : "env", snippet: t.slice(Math.max(0, i - 120), i + 200) }); break; }
      }
    });
  }
  return hits;
}

/** How a rollout ended: final position/health/food/inventory, nearby blocks and mobs, what it saw, grade notes. */
export function finalState(run: string) {
  const r = runsOf().find((x) => x.run === run);
  if (!r) throw new Error(`no rollout ${run}`);
  const s = load(r).summary ?? {};
  return { run, end: s.end, R: s.R, health: s.health, finalInventory: s.finalInventory, finalState: s.finalState ?? "not recorded (older rollout)", grades: s.grades, ...(s.origin ? { origin: s.origin } : {}), ...(s.setupErrors?.length ? { setupErrors: s.setupErrors } : {}) };
}

export const TRACES_DOC = `Rollout inspection: rollouts(envId) → [{run, R, end, calls, grades}]   readTrace(run, from=0, to=12) → turns (thinking, code, results)
  searchTraces(regex, envId?) → [{run, n, role, snippet}]   finalState(run) → end position, health, inventory, nearby blocks/mobs, grade notes`;
