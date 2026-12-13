// Recalculate every comparison from the recorded full orderings.
// Supplying a raw log path imports the corresponding Chromium trial.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { judgments, docs } from "./direct.mjs";

const bytes=await readFile(new URL("./direct.mjs",import.meta.url));
const sha256=createHash("sha256").update(bytes).digest("hex");
const expected=await readFile(new URL("./direct.sha",import.meta.url),"utf8");
assert(expected.startsWith(sha256+" "));
const models=["Xenova/all-MiniLM-L6-v2","local-hybrid-v2"];
function importLog(log) {
  const ranks={};
  for(const model of models) {
    ranks[model]=log[model][0].queries.map(({q,cos,hybrid,ui,title},i)=>{
      assert.equal(q,judgments[i].q);
      assert.equal(title,undefined);
      assert.deepEqual(hybrid.map(([id])=>id),ui);
      return {cosine:cos.map(([id])=>id), hybrid:ui};
    });
  }
  return {sha256,chromium:log.browser,ranks};
}
const data=process.argv[2]?importLog(JSON.parse(await readFile(process.argv[2],"utf8")))
  :JSON.parse(await readFile(new URL("./ranks.json",import.meta.url),"utf8"));
assert.equal(data.sha256,sha256);
if(process.argv[2]) console.log(JSON.stringify(data));
const summary={};
for(const model of models) {
  const ranks=data.ranks[model];
  assert.equal(ranks.length,judgments.length);
  summary[model]={};
  for(const method of ["cosine","hybrid"]){
    const totals={};
    for(const [i,{target,second,group}] of judgments.entries()){
      const order=ranks[i][method];
      assert.deepEqual(order.toSorted((a,b)=>a-b),docs.map((_,i)=>i+1));
      const stats=totals[group]??={n:0,firstDirect:0,directInFive:0,firstUseful:0};
      stats.n++;
      stats.firstDirect+=Number(target===order[0]);
      stats.directInFive+=Number(order.indexOf(target)<5);
      stats.firstUseful+=Number(target===order[0]||second===order[0]);
    }
    summary[model][method]=totals;
  }
}
if(!process.argv[2]) console.log(JSON.stringify(summary,null,2));
