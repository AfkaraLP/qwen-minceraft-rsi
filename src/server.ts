import { randomBytes } from "node:crypto";
// Starts a fresh 26.1 server for one episode (new world dir per episode for now; snapshots later).
// Vanilla 26.1 under the Fabric loader with ViaFabric, so a newer client (e.g. 26.3) can join to watch.
// Anyone other than the agent who joins is put in spectator mode and teleported to the agent.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync, symlinkSync, existsSync, readdirSync, readFileSync, unlinkSync, cpSync } from "node:fs";
import { resolve } from "node:path";
import { Rcon } from "./rcon.ts";

const VANILLA = resolve("server/26.1/server.jar");
const FABRIC = resolve("server/26.1-fabric");

export type Server = {
  port: number; rcon: Rcon; proc: ChildProcess; dir: string;
  /** Chat line for watchers (everyone but the agent). */
  say(text: string, color?: string): Promise<void>;
  /** Names of players other than the agent who are online now. */
  watchers(): Promise<string[]>;
  /** Shows a run_code call to watchers: action bar + first lines in chat. */
  showCall(n: number, code: string): Promise<void>;
  stop(): Promise<void>;
};

export async function startServer(opts: { dir: string; seed: string; port: number; rconPort: number; agentName?: string; announce?: string; rngSeed?: number; levelType?: "normal" | "flat"; worldFrom?: string;
  /** Called when someone other than the agent joins; default: spectator at the agent, shown the task. */
  onJoin?: (name: string) => void; onChat?: (name: string, text: string) => void; onLeave?: (name: string) => void }): Promise<Server> {
  if (!existsSync(`${FABRIC}/fabric-server-launch.jar`)) throw new Error("run scripts/fetch-server.sh first");
  const dir = resolve(opts.dir);
  mkdirSync(dir, { recursive: true });
  if (opts.worldFrom && !existsSync(`${dir}/world`)) cpSync(opts.worldFrom, `${dir}/world`, { recursive: true });
  // Share mods and Fabric's remapped-jar cache across episodes instead of redoing them per world.
  mkdirSync(`${FABRIC}/.fabric`, { recursive: true });
  for (const d of ["mods", ".fabric"]) if (!existsSync(`${dir}/${d}`)) symlinkSync(`${FABRIC}/${d}`, `${dir}/${d}`);
  writeFileSync(`${dir}/fabric-server-launcher.properties`, `serverJar=${VANILLA}\n`);
  const password = randomBytes(24).toString("hex");
  if (process.env.MC_EULA !== "true") throw new Error("Review https://aka.ms/MinecraftEULA and set MC_EULA=true only if you agree.");
  writeFileSync(`${dir}/eula.txt`, "eula=true\n");
  writeFileSync(`${dir}/server.properties`, Object.entries({
    "level-seed": opts.seed,
    "level-type": opts.levelType === "flat" ? "minecraft\\:flat" : "minecraft\\:normal",
    "server-port": opts.port,
    "server-ip": "127.0.0.1",
    "online-mode": false,
    "enable-rcon": true,
    "rcon.port": opts.rconPort,
    "rcon.password": password,
    "spawn-protection": 0,
    "difficulty": "normal",
    "gamemode": "survival",
    "view-distance": 6,
    "simulation-distance": 6,
    "max-players": 4,
    "white-list": false,
    "enforce-whitelist": false,
    "sync-chunk-writes": false,
    "motd": "minecraft-env",
  }).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");

  // Capped so a runaway server can't take the desktop down.
  const proc = spawn("systemd-run", ["--user", "--scope", "-q", "-p", "CPUQuota=300%", "-p", "MemoryMax=3G",
    "java", "-Xmx2G", "-jar", `${FABRIC}/fabric-server-launch.jar`, "nogui"], {
    cwd: dir, stdio: ["pipe", "pipe", "pipe"],
    // mcenv-determinism mod: same seed → same mob spawns in every rollout of a task.
    env: { ...process.env, ...(opts.rngSeed !== undefined ? { MCENV_RNG_SEED: String(opts.rngSeed) } : {}) },
  });
  // Never leave a server behind if this process dies (systemd-run --scope execs java, so this PID is the JVM).
  process.once("exit", () => { if (proc.exitCode === null) proc.kill("SIGKILL"); });
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => process.exit(130));
  process.once("uncaughtException", (e) => { console.error(e); process.exit(1); });

  let rcon: Rcon | undefined;
  const agent = opts.agentName ?? "Agent";
  const watchers = `@a[name=!${agent}]`;
  const tell = (who: string, text: string, color = "gray") =>
    rcon ? rcon.cmd(`tellraw ${who} ${JSON.stringify({ text, color })}`).then(() => {}) : Promise.resolve();
  const welcome = async (name: string) => {
    await rcon!.cmd(`gamemode spectator ${name}`);
    await rcon!.cmd(`tp ${name} ${agent}`);
    if (opts.announce) {
      await rcon!.cmd(`title ${name} times 10 80 20`);
      await rcon!.cmd(`title ${name} subtitle ${JSON.stringify({ text: opts.announce, color: "yellow" })}`);
      await rcon!.cmd(`title ${name} title ${JSON.stringify({ text: "Agent Task", color: "gold" })}`);
      await tell(name, `Task: ${opts.announce}`, "yellow");
    }
  };
  await new Promise<void>((ok, fail) => {
    let out = "", started = false;
    const timer = setTimeout(() => fail(new Error("server did not start in 240 s:\n" + out.slice(-2000))), 240_000);
    proc.stdout!.on("data", (d) => {
      const s = String(d);
      if (!started) {
        out += s;
        if (/Done \([\d.,]+s\)!/.test(out) && /RCON running/.test(out)) { started = true; clearTimeout(timer); ok(); }
      }
      for (const m of s.matchAll(/: (\w+) joined the game/g)) {
        if (m[1] === agent || !rcon) continue;
        if (opts.onJoin) { opts.onJoin(m[1]); continue; }
        console.log(`[env] watcher ${m[1]} joined → spectator`);
        void welcome(m[1]);
      }
      for (const m of s.matchAll(/: (\w+) left the game/g)) if (m[1] !== agent) opts.onLeave?.(m[1]);
      // Offline-mode chat is logged as "[Not Secure] <name> text".
      for (const m of s.matchAll(/(?:: |\] )<(\w+)> (.*)/g)) if (m[1] !== agent) opts.onChat?.(m[1], m[2].trim());
    });
    proc.stderr!.on("data", (d) => { if (!started) out += d; });
    proc.once("exit", (code) => { clearTimeout(timer); if (!started) fail(new Error(`server exited ${code}:\n${out.slice(-2000)}`)); });
  });

  rcon = await Rcon.connect(opts.rconPort, password);
  await rcon.cmd("whitelist off");
  // Same spawn point and weather in every rollout (vanilla scatters players within respawn_radius).
  await rcon.cmd("gamerule respawn_radius 0");
  await rcon.cmd("gamerule advance_weather false");
  const r = rcon;
  return {
    port: opts.port, rcon: r, proc, dir,
    say: (text, color = "aqua") => tell(watchers, text, color),
    async watchers() {
      const list = await r.cmd("list");
      return (list.split(":")[1] ?? "").split(",").map((s) => s.trim()).filter((n) => n && n !== agent);
    },
    async showCall(n, code) {
      const lines = code.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
      if (opts.announce) await r.cmd(`title ${watchers} actionbar ${JSON.stringify({ text: `${opts.announce} · call #${n}`, color: "yellow" })}`);
      await tell(watchers, `#${n} ` + lines.slice(0, 3).join(" ⏎ ").slice(0, 200) + (lines.length > 3 ? ` … (+${lines.length - 3} lines)` : ""));
    },
    async stop() {
      const exited = new Promise((ok) => proc.once("exit", ok));
      await r.cmd("stop").catch(() => {});
      r.close();
      await Promise.race([exited, new Promise((ok) => setTimeout(ok, 20_000))]);
      if (proc.exitCode === null) proc.kill("SIGKILL");
    },
  };
}

// ---------- viewing window after an episode ----------
const LINGER_DIR = resolve("runs");

/** Keep the server up while someone watches, at most maxSec. A new run evicts a lingering one (evictLingering). */
export async function lingerForWatchers(server: Server, maxSec = 120) {
  const pidFile = `${LINGER_DIR}/.linger-${process.pid}`;
  writeFileSync(pidFile, String(process.pid));
  try {
    const until = Date.now() + maxSec * 1000;
    if ((await server.watchers()).length) console.log(`[env] watchers online: staying up until they leave (max ${maxSec} s, or until the next run starts)`);
    while (Date.now() < until && (await server.watchers().catch(() => [])).length) await new Promise((r) => setTimeout(r, 2000));
  } finally { try { unlinkSync(pidFile); } catch {} }
}

/** Stop runs that are only lingering for watchers, so a new run gets the usual port. */
export async function evictLingering() {
  for (const f of existsSync(LINGER_DIR) ? readdirSync(LINGER_DIR).filter((f) => f.startsWith(".linger-")) : []) {
    const pid = Number(readFileSync(`${LINGER_DIR}/${f}`, "utf8"));
    try { process.kill(pid, "SIGTERM"); console.log(`[env] stopped lingering run ${pid}`); } catch {}
    try { unlinkSync(`${LINGER_DIR}/${f}`); } catch {}
    for (let i = 0; i < 40; i++) { try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 500)); } catch { break; } }
  }
}
