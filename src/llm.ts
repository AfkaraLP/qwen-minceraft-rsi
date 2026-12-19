// OpenAI-compatible chat client for a local SGLang server.

import { Agent } from "undici";

// Long thinking can take many minutes before the first byte; Node's fetch would give up after 300 s.
const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

export const LLM_URL = process.env.LLM_URL ?? "http://127.0.0.1:30050/v1";
export const LLM_MODEL = process.env.LLM_MODEL ?? "qwen4";

export type Msg =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[] }
  | { role: "assistant"; content: string | null; reasoning_content?: string; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export type Tool = { type: "function"; function: { name: string; description: string; parameters: object } };

export type ChatResult = {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  promptTokens: number;
  completionTokens: number;
  finishReason: string;
};

export class MalformedToolCall extends Error {}

export async function chat(
  messages: Msg[],
  opts: { tools?: Tool[]; maxTokens?: number; effort?: "off" | "low" | "high" | "xhigh"; temperature?: number; toolChoice?: "auto" | "required" } = {},
): Promise<ChatResult> {
  const body: Record<string, unknown> = {
    model: LLM_MODEL,
    messages,
    max_tokens: opts.maxTokens ?? 8192,
    temperature: opts.temperature ?? 1.0,
    top_p: 0.95,
    top_k: 20,
  };
  if (opts.tools) body.tools = opts.tools;
  if (opts.toolChoice) body.tool_choice = opts.toolChoice;
  if (opts.effort) body.chat_template_kwargs = { reasoning_effort: opts.effort };
  // SGLang answers 500 "malformed_tool_call" when qwen writes a tool call its parser can't read; a new sample usually
  // parses (temperature 1), so retry a few times before giving up with MalformedToolCall.
  let res!: Response;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(`${LLM_URL}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        // @ts-ignore undici dispatcher option on Node's fetch
        dispatcher,
      });
    } catch (e) {
      // "fetch failed" = network error before any response (e.g. a keep-alive socket the server closed while the
      // process was blocked): the request never ran, so resend a few times before giving up.
      if (attempt < 3 && e instanceof TypeError) { await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; }
      throw e;
    }
    if (res.ok) break;
    const text = await res.text();
    // "incomplete_tool_call" (output ended inside a <tool_call> block) is the same failure: resample, then let the caller recover.
    if (/malformed_tool_call|incomplete_tool_call/.test(text)) {
      if (attempt < 2) continue;
      throw new MalformedToolCall(text);
    }
    throw new Error(`LLM ${res.status}: ${text}`);
  }
  const j = (await res.json()) as any;
  const c = j.choices[0];
  return {
    content: c.message.content ?? "",
    reasoning: c.message.reasoning_content ?? "",
    toolCalls: c.message.tool_calls ?? [],
    promptTokens: j.usage?.prompt_tokens ?? 0,
    completionTokens: j.usage?.completion_tokens ?? 0,
    finishReason: c.finish_reason,
  };
}

/** Pulls the first JSON value out of model text (it sometimes wraps JSON in prose or code fences). */
export function extractJson(text: string): unknown {
  const fence = text.match(/```(?:json)?\s*\n([\s\S]*?)```/);
  const src = fence ? fence[1] : text;
  const start = src.search(/[[{]/);
  if (start < 0) throw new Error("no JSON found");
  const open = src[start], close = open === "[" ? "]" : "}";
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return JSON.parse(src.slice(start, i + 1));
  }
  throw new Error("unterminated JSON");
}
