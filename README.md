# qwen-minceraft-rsi

Generate, play and grade Minecraft Java environments with a tool-using language model. Each task is a JSON file that describes a world, a starting inventory, a goal, available tools and a grading rubric.

[188 environments](https://huggingface.co/datasets/AfkaraLP/Qwen-RSI-Minecraft) · [Example task](envs/examples/mine-diamonds.json) · [Environment schema](src/env/spec.ts)

## Architecture

```mermaid
flowchart TD
    Author["Task author"] --> Builder["Builder API"]
    Builder --> Spec["JSON environment"]
    Library["Examples and downloads"] --> Spec
    Spec --> Check{"Schema valid?"}
    Check -->|No| Errors["Validation errors"]
    Check -->|Yes| Runner["Episode runner"]
    Model["Model endpoint"] <-->|Observations and tool calls| Runner
    Runner <-->|Mineflayer and RCON| World["Minecraft Java + Fabric"]
    Runner -->|Episode record| Grader["Task grader"]
    Grader --> Trace["Trajectory and reward"]
    Trace --> Scorer["Scoring and diagnosis"]
    Trace --> Dashboard["Review dashboard"]
    Scorer -->|Task summary| Dashboard
    Dashboard -.->|Request a revision| Author
```

The [author](src/author.ts) builds a task once. The [runner](src/run.ts) creates a fresh world for each attempt, and the [grader](src/env/runtime.ts) evaluates the task’s rules. The [scorer](src/score.ts) combines attempts so you can inspect failures and request changes in the [dashboard](src/dashboard.ts).

## Explore the tasks first

Use Node.js 22.18+ and npm. The eight bundled examples and schema tests work without a GPU, a model or a running game. Run `npm run check` on Linux with Python 3 to include the TypeScript and episode watchdog checks.

```bash
git clone https://github.com/AfkaraLP/qwen-minceraft-rsi.git
cd qwen-minceraft-rsi
npm ci --ignore-scripts
npm test
node scripts/download.ts signal
node scripts/validate.ts downloads/signal
```

| Download argument | Count | When to use it |
|---|---:|---|
| `signal` | 23 | Explore a compact set of tasks with varied scores |
| `clean6` | 24 | Inspect the Clean 6 task set |
| `hard6` | 26 | Explore combat, crafting and other hard tasks |
| `approved` | 39 | Browse tasks marked approved during review |
| `catalog` | 188 | Explore all specs, including unscored and rejected experiments |

Downloads go into separate directories under `downloads/` and leave existing files intact. The sets overlap. Read [a mining task](envs/examples/mine-diamonds.json) alongside the [schema](src/env/spec.ts) and [grader](src/env/runtime.ts) to see how a goal translates into a score.

## Generate a task

Use a local OpenAI-compatible endpoint that supports tools and the sampling extensions in [llm.ts](src/llm.ts). The default model name is `qwen4`. Generation can run without the game server.

**Run this in an isolated environment.** The author and player execute model-generated JavaScript. Node's VM does not isolate hostile code. Use a disposable machine without credentials, sensitive mounts or access to private services. Some tools can fetch external pages. Review generated specs before running them.

```bash
export LLM_URL=http://127.0.0.1:30050/v1
export LLM_MODEL=qwen4
npm run generate -- 3
node scripts/validate.ts envs/generated
```

The [author](src/author.ts) uses the [builder API](src/env/builder.ts) to propose tasks. Saved environments go to `envs/generated/`. Hidden log files stay local. Optional web search uses `SEARXNG_URL`.

| Goal | Command |
|---|---|
| Break a task into smaller goals | `node src/author.ts split envs/examples/mine-diamonds.json` |
| Generate an easier variant | `node src/author.ts ease envs/examples/reach-the-end.json` |
| Raise the difficulty | `node src/author.ts harden envs/examples/breed-two-cows.json` |
| Turn gameplay notes into tasks | `node src/author.ts trace summary.txt 3` |

## Run a Minecraft episode

The game runner uses Linux with a systemd user session, Python 3, JDK 25, curl and unzip. Run these commands from the repository root. Setup downloads Minecraft Java 26.1, Fabric and client textures. No game binaries or textures are bundled.

```bash
bash scripts/fetch-server.sh
bash scripts/build-mod.sh
bash scripts/fetch-textures.sh
```

Read the [Minecraft EULA](https://aka.ms/MinecraftEULA). Set `MC_EULA=true` only if you agree. Set `LLM_MODEL` to a model name served by your endpoint.

```bash
WATCH=0 npm run play -- downloads/signal/shaft-escape.json high
WATCH=0 npm run score -- downloads/signal/shaft-escape.json 8 high
```

The first command starts a fresh game and writes a trajectory under `runs/`. The second requests up to eight trials and can stop early for diagnosis. A score of at least 0.8 counts as a pass. To play manually, run `node src/play.ts envs/examples/mine-diamonds.json` and join the printed local port.

Run `npm run dashboard` and open [localhost:8766](http://127.0.0.1:8766) for task review and trace inspection. The dashboard indexes `envs/examples`, `envs/canonical` and `envs/generated`. Automatic scoring is off by default. Keep the dashboard and offline game server on loopback. The dashboard has no authentication.

## Additional tools

- [MCP server](src/mcp.ts) exposes task authoring and review tools over stdio.
- [Training helpers](training) provide standalone utilities for reward shaping, repetition checks and context windows.

Independent research project. No affiliation with Mojang, Microsoft or the Qwen team.
