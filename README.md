# qwen-minceraft-rsi

Generate, play and grade Minecraft Java environments with a tool-using language model. Each task is a JSON file that describes a world, a starting inventory, a goal, available tools and a grading rubric.

[188 environments](https://huggingface.co/datasets/AfkaraLP/Qwen-RSI-Minecraft) · [Qwen4 Clean 6 adapter](https://huggingface.co/AfkaraLP/Qwen4-35B-A3B-Minecraft-Clean6) · [Rollout statistics](https://huggingface.co/AfkaraLP/Qwen4-35B-A3B-Minecraft-Clean6/tree/main/stats) · [Hard 6 adapter](https://huggingface.co/AfkaraLP/Qwen4-35B-A3B-Minecraft-Hard6)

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
| `signal` | 23 | Start with groups that produced nonzero training advantages |
| `clean6` | 24 | Inspect every task sampled through Clean step 6 |
| `hard6` | 26 | Get the skills pilot and hard practice tasks |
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

Read the [Minecraft EULA](https://aka.ms/MinecraftEULA). Set `MC_EULA=true` only if you agree. To use the optional adapter, first load it as `clean6` on your inference server using the [model card](https://huggingface.co/AfkaraLP/Qwen4-35B-A3B-Minecraft-Clean6), then set `LLM_MODEL=qwen4:clean6`.

```bash
WATCH=0 npm run play -- downloads/signal/shaft-escape.json high
WATCH=0 npm run score -- downloads/signal/shaft-escape.json 8 high
```

For Hard 6, load its adapter directly on the base model as `hard6` and use `LLM_MODEL=qwen4:hard6`.

The first command starts a fresh game and writes a trajectory under `runs/`. The second requests up to eight trials and can stop early for diagnosis. A score of at least 0.8 counts as a pass. To play manually, run `node src/play.ts envs/examples/mine-diamonds.json` and join the printed local port.

Run `npm run dashboard` and open [localhost:8766](http://127.0.0.1:8766) for task review and trace inspection. The dashboard indexes `envs/examples`, `envs/canonical` and `envs/generated`. Automatic scoring is off by default. Keep the dashboard and offline game server on loopback. The dashboard has no authentication.

## What did the agent learn?

Clean 6 used 24 tasks and 191 scored attempts. It passed 16/32 on the independent evaluation, compared with 14/32 for base. On a fresh retest of five of those tasks it passed 22/40, compared with 23/40 for base. Hard 6 also passed 22/40 on the fresh retest. These results leave general improvement uncertain. The suite did not test a full survival playthrough.

The [training helpers](training) cover reward shaping, repetition checks and context windows. The GPU trainer and machine-specific serving stack are separate from this environment project. The [dataset card](https://huggingface.co/datasets/AfkaraLP/Qwen-RSI-Minecraft) explains how to avoid overlap between training and evaluation.

Independent research project. No affiliation with Mojang, Microsoft or the Qwen team.
