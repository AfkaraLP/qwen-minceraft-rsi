import assert from "node:assert/strict";
import { loopDirectionError as check } from "../src/loopDirection.ts";
assert.ok(check("const results=[];\nfor (let x=-16; x<=-13; x--){\n for(const z of [1,2,3]){try{await action()}catch(e){results.push(e)}}}"));
assert.ok(check("for(var k=5;k>0;++k) work()"));
for (const code of ["for(let x=-16;x<=-13;x++) work()", "for(let x=-16;x>=-13;x++) work()", "for(let x=3;x>0;--x) work()", "for(let x=0;x<5;x--){if(done)break}", "// for(let i=0;i<5;i--)"]) assert.equal(check(code),null);
console.log("direction tests passed");
