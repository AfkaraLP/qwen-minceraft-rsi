import type { EnvSpec } from "./spec.ts";
type Read = (x:number,y:number,z:number)=>{name:string,getProperties:()=>Record<string,unknown>}|null;
const gates:Record<string,[number,number,boolean]> = {
  "place-and-close-pen-gate":[5,9,false], "probe-gate-visual":[3,8,false],
  "herd-chicken-and-close-gate":[4,8,true], "lead-chicken-into-pen-easier":[6,10,true]
};
export function hardStructure(spec:EnvSpec,read:Read,primary:number) {
  const result=(score:number,note:string)=>({score,note:"Block state · "+note});
  if(Object.hasOwn(gates,spec.id)){
    const [west,east,herd]=gates[spec.id];
    // No passive credit for an initially closed gate while the chicken is outside.
    if(herd && primary<1)return result(0,"chicken outside");
    for(let x=west;x<=east;x++)for(let z=-2;z<=2;z++){
      if(x===west && z===0)continue;
      if((x===west||x===east||Math.abs(z)===2)&&read(x,0,z)?.name!=="oak_fence")
        return result(0,"broken pen");
    }
    const gate=read(west,0,0);
    if(gate?.name!=="oak_fence_gate")return result(0,"empty doorway");
    const {open,facing}=gate.getProperties();
    if(open===false && (facing==="east"||facing==="west"))return result(1,"closed and aligned");
    return result(herd?0:0.5,"open or misaligned");
  }
  if(["cactus-farm-fence-finish-far-line","cactus-farm-far-line-orient"].includes(spec.id)){
    for(let x=10;x<=16;x++)if(read(x,1,4)?.name!=="oak_fence")return result(0,"incomplete far line");
    for(const op of spec.setup){
      if(op.op==="setblock" && read(...op.at)?.name!==op.block)return result(0,"changed "+op.block);
      if(op.op==="fill"){
        const [X,Y,Z]=op.box.to;
        for(let x=op.box.from[0];x<=X;x++)for(let y=op.box.from[1];y<=Y;y++)for(let z=op.box.from[2];z<=Z;z++)
          if(read(x,y,z)?.name!==op.block)return result(0,"changed floor");
      }
    }
    return result(1,"complete far line and intact setup");
  }
  return null;
}
