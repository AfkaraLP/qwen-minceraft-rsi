import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { gradeTerm, regionCells, type EpisodeRecord, type Origin } from "./env/runtime.ts";
import type { EnvSpec } from "./env/spec.ts";
import type { Server } from "./server.ts";
import type { Bot } from "mineflayer";

const line = "hopper-line-to-chest";
export function variant(spec: EnvSpec, url: string, history?: number[]) {
  // Hard-task practice uses frozen specs. Enable the baseline audit without changing the world.
  const hard = /^http:\/\/127\.0\.0\.1:\d+\/t\/mc-dppo-2-hard-(?:s|eval)(\d{4})-(.+)-\d+\/v1$/.exec(url);
  if (hard && hard[2]===spec.id)
    return {step:Number(hard[1]),level:0,mastery:0,seed:spec.world.seed,spawn:spec.player.spawn};
  const match = /^http:\/\/127\.0\.0\.1:30051\/t\/mc-dppo-2-clean-s(\d{4})-(.+)-\d+\/v1$/.exec(url);
  if (!match || match[2] !== spec.id || Number(match[1]) < 2) return null;
  const step = Number(match[1]);
  // One stable world per eight-rollout group, including after a retry.
  const hash = createHash("sha256").update("mc-clean-v1/"+step+"/"+spec.id).digest();
  const folder = homedir()+"/skyrl-mc/runs/mc-dppo-2-clean";
  const prior: number[] = [];
  let own=0;
  // Use integrity-adjusted task success, before efficiency or repetition shaping.
  for(let k=1; k<step && !history; k++) {
    const file=folder+"/step_"+String(k).padStart(4,"0")+"/training_rewards.json";
    if(!existsSync(file)) continue;
    const groups=new Map<string,number[]>();
    for(const r of JSON.parse(readFileSync(file,"utf8")).episodes) {
      if(r.env!==spec.id && !(r.env.startsWith("cactus-farm-") && spec.id.startsWith("cactus-farm-"))) continue;
      const scores=groups.get(r.env) ?? [];
      scores.push(Number(r.R>=.8));
      groups.set(r.env,scores);
    }
    for(const [id,scores] of groups) {
      if(scores.length<6) continue;
      const pass=scores.reduce((a,b)=>a+b,0)/scores.length;
      prior.push(pass);
      if(id===spec.id) own=pass;
    }
  }
  if(history) {prior.push(...history); own=history.at(-1)??0;}
  const recent = prior.slice(-4);
  const mastery = recent.length ? recent.reduce((a,b)=>a+b,0)/recent.length : 0;
  const level = mastery>=.75 ? 2 : mastery>=.5 ? 1 : 0;
  if (spec.world.type==="flat" && !spec.world.map) {
    spec.world.rngSeed=hash.readUInt32LE(0)%2147483646+1;
    if (!/coordinate|[xz]\s*=/i.test(spec.goal)) spec.world.seed=String(hash.readUInt32LE(4));
    // Open grass outside the south wall. Never move a player inside a prepared structure.
    if (spec.id.startsWith("cactus-farm-") && JSON.stringify(spec.player.spawn)==="[13,0,9]") {
      spec.player.spawn=[11+hash[8]%5,0,9+level*3];
    }
  }
  // Repeated practice only. Tighten the available budget when the *same*
  // task already has at least four successes out of eight, never on a new goal.
  if (step>=10 && level>0 && own>=.5)
    spec.agent.budgetTokens=Math.floor(spec.agent.budgetTokens*(own>=.75 ? .9 : .95));
  if (spec.id===line) spec.goal+=" Make the line functional: each hopper must face east (use the state facing=east) so a test item inserted at the west end reaches the chest.";
  return {step,level,mastery,seed:spec.world.seed,spawn:spec.player.spawn};
}

export async function baseline(spec: EnvSpec, ep: EpisodeRecord, server: Server, bot: Bot, o: Origin) {
  const initial: (number|string)[]=[];
  for(const [i,t] of spec.grading.terms.entries()) {
    if(t.kind==="judge") initial.push(JSON.stringify(regionCells(bot,o,t.region)));
    else if(t.kind==="sim_chest") throw Error("Simulation needs an isolated pre-action world");
    else initial.push((await gradeTerm(t,i,spec,ep,server,bot,o)).score);
  }
  return initial;
}

// Only after the raw grade is saved in memory. An injected marker tests actual transport.
export async function transport(server: Server,o: Origin) {
  const cmd=(s:string)=>server.rcon.cmd(s);
  const pos=(x:number)=>[o.x+x,o.y+1,o.z+5].join(" ");
  const item="minecraft:amethyst_shard";
  const has=async (x:number)=>(await cmd("data get block "+pos(x)+" Items")).includes(item);
  if(await has(13)) return false;
  await cmd("execute if block "+pos(3)+" minecraft:hopper run item replace block "+pos(3)+" container.0 with "+item);
  if(!await has(3)) return false;
  const ticks=async()=>Number((await cmd("time query gametime")).match(/\d+/)?.[0]);
  const start=await ticks();
  try {
    await cmd("tick step 120");
    for(let i=0;i<60;i++){
      await new Promise(resolve=>setTimeout(resolve,200));
      if(await has(13)) return true;
      if((await ticks())-start>=120) return false;
    }
    throw Error("Transport simulation failed to advance");
  } finally {await cmd("tick freeze");}
}

export async function audit(spec:EnvSpec,initial:(number|string)[],g:{R:number;health:number;results:{score:number;note?:string}[]},server:Server,bot:Bot,o:Origin) {
  const terms=spec.grading.terms;
  const free:number[]=[];
  const credits=terms.map((t,i)=>{
    const start=initial[i];
    if(typeof start==="string") {
      if(t.kind!=="judge") throw Error("Wrong baseline");
      // Returning the gate to closed after herding is earned even if block names are unchanged.
      if(i===1 && ["lead-chicken-into-pen-easier","herd-chicken-and-close-gate"].includes(spec.id)
          && initial[0]===0 && g.results[0].score===1 && g.results[i].note==="Block state · closed and aligned")
        return g.results[i].score*t.weight;
      if(start===JSON.stringify(regionCells(bot,o,t.region))) {free.push(i);return 0;}
      return g.results[i].score*t.weight;
    }
    if(start>0) free.push(i);
    return Math.max(0,g.results[i].score-start)*t.weight;
  });
  const base=spec.grading.combine==="max"? Math.max(...credits): credits.reduce((a,b)=>a+b,0)/terms.reduce((s,t)=>s+t.weight,0);
  const hp=spec.grading.healthMultiplier===false?1:Math.max(0,Math.min(20,g.health))/20;
  const functional=spec.id===line && g.results[0].score===1 ? await transport(server,o) : null;
  const score=Math.min(g.R,base*hp)*(spec.id===line && functional!==true ? .7 : 1);
  return {score,free,baseline:initial.map(x=>typeof x==="string"?"visual diff":x),functional};
}
