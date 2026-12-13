import fs from 'node:fs/promises';
import { build, preview } from 'vite';
import { chromium } from 'playwright';
import { resolve,join,dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
const here=dirname(fileURLToPath(import.meta.url));
const source=resolve(process.argv[2]??'.');
const require=createRequire(import.meta.url);
const sha=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
const judgment=await sha(join(here,'cases.mjs'));
assert.equal(judgment,(await fs.readFile(join(here,'splits.sha'),'utf8')).split(' ')[0]);
const {cases}=await import('./cases.mjs');
const id=i=>'2026-06-17@f'+(i+1);
const spaces=cases.map(c=>({
  files:Object.fromEntries(c.docs.map((doc,i)=>[id(i),doc])),
  queries:(c.questions??[]).map(([q])=>q)
}));
function assess(results){
  const summary={},failures=[];
  function count(metric,ok,n,t){
    const stats=summary[metric]??={ok:0,n:0};
    stats.n++;
    if(ok)stats.ok++;
    else failures.push([metric,n+1,t+1]);
  }
  assert.equal(results.length,cases.length);
  results.forEach(({rows,pairs},n)=>{
    const {questions=[],relations=[]}=cases[n];
    assert.equal(rows.length,questions.length);
    rows.forEach(({title,whole,literal,order},t)=>{
      const [,target,expectedPhrase,expectedLiteral]=questions[t];
      const acceptable=target?[target]:expectedPhrase;
      count('promotedTitle',title===target,n,t);
      count('wholePhraseSet',String(whole)===String(expectedPhrase),n,t);
      count('literalSet',String(literal)===String(expectedLiteral),n,t);
      if(acceptable.length) count('firstDestination',acceptable.includes(order[0]),n,t);
    });
    relations.forEach(([a,b,eligible,edge],t)=>{
      const pair=pairs.find(([i,j])=>a===i&&b===j);
      assert(pair);
      count('textEligibility',pair[2]===eligible,n,t);
      if(edge!==null) count('directEdge',pair[3]===edge,n,t);
    });
  });
  return {summary,failures,results};
}
const dir=await fs.mkdtemp(join(tmpdir(),'blind-'));
let browser,server;
try{
  await build({configFile:false,publicDir:false,logLevel:'error',resolve:{alias:{$src:join(source,'src')}},build:{outDir:dir,emptyOutDir:false,rolldownOptions:{input:join(here,'client.mjs'),output:{entryFileNames:'run.js'}}}});
  await fs.writeFile(join(dir,'index.html'),'<!doctype html><meta charset="utf-8"><script type="module" src="/run.js"></script>');
  const wasm=require.resolve('onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm');
  await fs.symlink(join(source,'public/models'),join(dir,'models'),'dir');
  await fs.symlink(dirname(wasm),join(dir,'ort'),'dir');
  server=await preview({configFile:false,logLevel:'error',build:{outDir:dir},preview:{host:'127.0.0.1',port:0}});
  const origin=server.resolvedUrls.local[0];
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
  const model='Xenova/all-MiniLM-L6-v2';
  const out={judgment,browser:browser.version(),model:await sha(join(source,'public/models',model,'onnx/model_quantized.onnx')),wasm:await sha(wasm),files:{},models:{}};
  for(const f of ['engine/lexicalSearch.ts','engine/contextScorer.ts','engine/wikilinks.ts','searchText.ts','storage.ts','engine/semanticEngine.ts'])out.files[f]=await sha(join(source,'src',f));
  for(const modelId of [model,'local-hybrid-v2']){
    const context=await browser.newContext({serviceWorkers:'block'}),errors=[];
    await context.route('**/*',route=>{
      if(route.request().url().startsWith(origin))return route.continue();
      errors.push('external request');return route.abort();
    });
    const page=await context.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin);
    const result=await page.evaluate(async args=>globalThis.measure(...args),[spaces,modelId]);
    assert.deepEqual(errors,[]);
    out.models[modelId]=assess(result);
    await context.close();
  }
  console.log(JSON.stringify(out,null,2));
}finally{
  await browser?.close();
  await server?.close();
  await fs.rm(dir,{recursive:true,force:true});
}
