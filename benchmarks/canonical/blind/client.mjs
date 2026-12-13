import { parse } from '$src/storage.ts';
import { createWikilinkIndex } from '$src/engine/wikilinks.ts';
import { createContextIndex } from '$src/engine/contextScorer.ts';
import { LatticeSemanticEngine } from '$src/engine/semanticEngine.ts';
import { WebWorkerEmbedder, validVector } from '$src/engine/embedder.ts';
import { rankByRelevance, interruptedTitle } from '$src/engine/lexicalSearch.ts';
import { searchQuery, prioritizeTitle, textMatches } from '$src/searchText.ts';

// Receives only opaque files, queries and requested inference backend.
globalThis.measure=async function(spaces,modelId){
  const worker=new WebWorkerEmbedder(modelId);
  const results=[];
  try{
    for(const {files,queries} of spaces){
      const notes=parse(files);
      const ids=Object.keys(files);
      const id=x=>ids.indexOf(x)+1;
      const number=h=>id(h.note.id);
      const ascending=(a,b)=>a-b;
      const links=createWikilinkIndex(notes);
      const context=createContextIndex(notes,undefined,links);
      const engine=new LatticeSemanticEngine({modelId,deferLayout:true},null,worker);
      const graph=await engine.processNotes(notes,undefined,undefined,links);
      const local=modelId==='local-hybrid-v2';
      if(graph.modelRevision!==modelId||graph.backend!==(local?'local-hybrid':'transformers-wasm')) throw Error('Backend mismatch');
      const cache=Object.values(engine.exportCache().entries);
      if(cache.length!==ids.length||!cache.every(e=>validVector(e.vector,local))) throw Error('Invalid cache');
      const pairs=[];
      for(let a=0;a<notes.length;a++) for(let b=a+1;b<notes.length;b++){
        const edge=graph.edges.find(e=>[e.source,e.target].includes(notes[a].id)&&[e.source,e.target].includes(notes[b].id));
        pairs.push([id(notes[a].id),id(notes[b].id),context.allowsText(a,b),!!edge]);
      }
      const rows=[];
      for(const raw of queries){
        const {text:q,exact}=searchQuery(raw);
        if(exact||!q) throw Error('Expected an unquoted query');
        const ranked=await engine.searchNotes(q,notes);
        if(ranked.length!==ids.length || new Set(ranked.map(number)).size!==ids.length ||
           ranked.some(h=>!number(h)||!Number.isFinite(h.score))) throw Error('Inconsistent ranking');
        const target=links.title(q)??interruptedTitle(q,ranked);
        const order=prioritizeTitle(ranked,target).map(number);
        // With zero cosine a whole phrase scores .8 or 1. Term-only scores are
        // strictly below .8 by the unchanged blend, in either scoring branch.
        const whole=rankByRelevance(q,notes,()=>0).filter(h=>h.score>=.8).map(number).sort(ascending);
        const literal=textMatches(notes,q).map(number).sort(ascending);
        rows.push({title:target?id(target.id):0,whole,literal,order});
      }
      results.push({pairs,rows});
    }
  }finally{worker.terminate();}
  return results;
};
