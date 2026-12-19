// Web access for agents: minecraft.wiki (MediaWiki API, keyless) always; general web search through a SearXNG
// instance when SEARXNG_URL is set (keyless engines like DuckDuckGo bot-block scripts); any page as plain text.
import { convert } from "html-to-text";

// An honest bot UA: Cloudflare-fronted sites (minecraft.wiki) reject a browser UA whose TLS fingerprint doesn't match.
const UA = "minecraft-env/0.1 (research tool for an RL environment)";
const SEARXNG = (process.env.SEARXNG_URL ?? "").replace(/\/$/, "") || undefined;

async function get(url: string, accept = "*/*") {
  const r = await fetch(url, { headers: { "user-agent": UA, accept }, redirect: "follow", signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r;
}
const strip = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#039;/g, "'");

export async function wikiSearch(query: string, n = 6) {
  const j: any = await (await get(`https://minecraft.wiki/api.php?action=query&list=search&format=json&srlimit=${n}&srsearch=${encodeURIComponent(query)}`)).json();
  return (j.query?.search ?? []).map((s: any) => ({ title: s.title, url: `https://minecraft.wiki/w/${encodeURIComponent(s.title.replace(/ /g, "_"))}`, snippet: strip(s.snippet) }));
}

export async function readPage(title: string, chars = 4000) {
  const j: any = await (await get(`https://minecraft.wiki/api.php?action=query&prop=extracts&explaintext=1&format=json&redirects=1&titles=${encodeURIComponent(title)}`)).json();
  const page: any = Object.values(j.query?.pages ?? {})[0];
  return page?.extract ? page.extract.slice(0, chars) : `no wiki page "${title}"`;
}

/** minecraft.wiki hits, plus general web hits when SearXNG is configured. */
export async function webSearch(query: string, n = 8) {
  const [wiki, web] = await Promise.allSettled([
    wikiSearch(query, 5),
    SEARXNG ? get(`${SEARXNG}/search?format=json&q=${encodeURIComponent(query)}`, "application/json").then((r) => r.json()).then((j: any) =>
      (j.results ?? []).slice(0, n).map((x: any) => ({ title: x.title, url: x.url, snippet: x.content ?? "" }))) : Promise.resolve([]),
  ]);
  const out = [...(wiki.status === "fulfilled" ? wiki.value.map((w: any) => ({ ...w, title: `[Minecraft Wiki] ${w.title}` })) : []),
    ...(web.status === "fulfilled" ? web.value : [])];
  if (!SEARXNG) (out as any).note = "general web search is off (no SEARXNG_URL); only minecraft.wiki results";
  return out;
}

/** Any web page as plain text (navigation and scripts dropped), from `offset`. */
export async function fetchUrl(url: string, chars = 6000, offset = 0) {
  const r = await get(url, "text/html,application/json,text/plain");
  const type = r.headers.get("content-type") ?? "";
  const body = await r.text();
  const text = /html/.test(type) ? convert(body, { wordwrap: false, selectors: [{ selector: "a", options: { ignoreHref: true } }, { selector: "img", format: "skip" }, { selector: "nav", format: "skip" }] }) : body;
  return text.slice(offset, offset + chars) + (text.length > offset + chars ? `\n…(${text.length - offset - chars} more chars; fetchUrl(url, chars, ${offset + chars}))` : "");
}

export const WEB_DOC = `Web: await webSearch(query) → [{title, url, snippet}] (minecraft.wiki${SEARXNG ? " + general web" : " only"})   await readPage(wikiTitle, chars)   await fetchUrl(url, chars=6000, offset=0) → page text`;
