// Diagnosis of an env from its rollouts, by qwen: is a failure (or a too-easy pass) the environment's, the grader's,
// or the model's doing?
//   env_issue     the world/setup is broken or the goal is impossible from this start      → fix the env
//   grader_issue  the terms don't measure the goal (miss a success, reward for free, check the wrong thing) → fix the grading
//   model_issue   a fair, correctly graded task the agent can't do yet                    → split, else make easier
//   ok            (early check only) nothing wrong with the task
import type { EnvSpec } from "./spec.ts";
import { chat, extractJson } from "../llm.ts";
import { readTrace, searchTraces, finalState } from "./traces.ts";

export type Verdict = "env_issue" | "grader_issue" | "model_issue" | "ok";
export type Diagnosis = { verdict: Verdict; reason: string; runs: string[] };

function evidence(run: string) {
  const fs = finalState(run), tr = readTrace(run, 0, 400);
  const turns = tr.turns.length > 14 ? [...tr.turns.slice(0, 6), { n: -1, role: "env", text: `… ${tr.turns.length - 14} turns omitted …` }, ...tr.turns.slice(-8)] : tr.turns;
  const errors = searchTraces("Error|cannot|not obtainable|no path|unknown|out of reach", undefined, 400).filter((h) => h.run === run).slice(0, 10);
  return `ROLLOUT ${run}: end ${fs.end}, R ${fs.R}
Grades: ${JSON.stringify(fs.grades)}
Site origin (absolute): ${JSON.stringify((fs as any).origin ?? "unknown")}. The spec's setup/grading coordinates are relative to it; positions in the trace and final state are absolute (absolute = origin + relative). Don't call that offset a mismatch.
Final state: ${JSON.stringify(fs.finalState).slice(0, 2500)}${fs.setupErrors ? `\nSetup commands that FAILED (the world lacks what they should have built): ${JSON.stringify(fs.setupErrors).slice(0, 2000)}` : ""}
Errors: ${JSON.stringify(errors).slice(0, 2500)}
Turns (first and last): ${JSON.stringify(turns).slice(0, 9000)}`;
}

/** mode "early": after the first rollout, may answer ok. mode "too_hard": all rollouts failed, pick the cause. */
export async function diagnose(spec: EnvSpec, runs: string[], mode: "early" | "too_hard" | "too_easy"): Promise<Diagnosis> {
  const verdicts = mode === "early" ? ["env_issue", "grader_issue", "ok"] : ["env_issue", "grader_issue", "model_issue"];
  const prompt = `You diagnose RL environments for a Minecraft agent (it plays survival by writing JS against a game API). ${mode === "early"
    ? "Before more rollouts are spent, check the first one for problems with the task itself."
    : mode === "too_hard" ? `The agent failed this env in nearly every rollout (${runs.length} shown). Decide whose fault that is.`
    : `The agent passed this env in nearly every rollout (${runs.length} shown). Decide why it is so easy: did it really do the task, or did the env or the grading hand it the reward?`}

ENV SPEC:
${JSON.stringify(spec)}

${runs.map(evidence).join("\n\n")}

Verdicts:
- env_issue: the environment is broken: setup destroyed or missing (crops pop off, mobs absent, structures not where the goal says), the goal refers to something the setup never creates (a "marked area", a chest, a field, a pen: check the setup ops; if the agent searches for it in its thinking, that's the sign), the start lacks what the task needs (e.g. no blocks to build with), the goal is impossible from this start, or the agent's API cannot express a needed action. Fix: repair the env.
- grader_issue: the grading terms don't measure the goal: the agent achieved it but a term didn't count it, a term is satisfied for free (start state, kit, doing nothing), or the terms check something other than the goal. Fix: repair the grading.
${mode === "early" ? "- ok: no problem with the task; the agent playing badly, running out of tokens or dying is fine."
  : mode === "too_hard" ? "- model_issue: the env and its grading are fine; the task is just too hard for this agent right now (it played badly, got lost, ran out of tokens, died). Fix: split it up or make it easier."
  : "- model_issue: the env and its grading are fine and the agent really did the task; it is simply good at it now. Fix: make it harder."}
Answer with JSON only: {"verdict": ${verdicts.map((v) => `"${v}"`).join(" | ")}, "reason": "one or two sentences with the evidence"}`;
  let why = "";
  for (let i = 0; i < 3; i++) {
    try {
      const r = await chat([{ role: "user", content: prompt }], { effort: "low", maxTokens: 8000 });
      const j = extractJson(r.content || r.reasoning) as any;
      if (j && verdicts.includes(j.verdict)) return { verdict: j.verdict, reason: String(j.reason ?? ""), runs };
      why = `unexpected answer: ${JSON.stringify(j).slice(0, 120)}`;
    } catch (e) { why = String((e as Error).message).slice(0, 160); }
  }
  return { verdict: mode === "early" ? "ok" : "model_issue", reason: `diagnosis gave no answer (${why}); assuming the default`, runs };
}
