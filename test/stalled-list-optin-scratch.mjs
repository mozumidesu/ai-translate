import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createRequire} from "node:module";
const esbuild=createRequire(import.meta.url)("esbuild"),root=new URL("../",import.meta.url).pathname;
const out=await mkdtemp(join(tmpdir(),"late-stall-"));
let passed=0,failed=0;
try {
 await esbuild.build({stdin:{contents:`export {useHost} from "./core/host";export {useNet} from "./core/net";export {translate,translateBatch,forgetAnswers} from "./core/translate";export {useVault,refreshKeys,credentialTag} from "./core/vault";`,loader:"ts",resolveDir:root},bundle:true,format:"esm",platform:"neutral",outfile:join(out,"bundle.mjs")});
 const m=await import(join(out,"bundle.mjs"));
 const base="https://fixture.invalid/v1",key="fixture-only-key-1234",ref="one:openai";
 const config={providerSlots: JSON.stringify([{id:"one",provider:"openai",keys:{},models:{openai:"fixture"},baseUrls:{openai:base}}]),receivedLanguage:"Russian",sentLanguage:"Russian",glossary:"",extraInstructions:"",gender:"unset",formality:"match",locale:"en",useContext:false,fallbackProvider:"none"};
 m.useHost({config:()=>config,set:()=>{},recent:()=>[],meId:()=>undefined,notice:()=>{}});
 const missing={keys:{},protection:"browser"},right={keys:{[ref]:{provider:"openai",baseUrl:base,hint:"1234",credential:await m.credentialTag(key,ref)}},protection:"browser"};
 const wrong={keys:{[ref]:{...right.keys[ref],baseUrl:"https://other.invalid/v1"}},protection:"browser"};
 let state,lists=0,calls=0,stall,release,seq=0;
 const vault={list:async()=>{lists++;if(stall)await stall;return state},save:async()=>state,forget:async()=>state,reveal:async()=>state.keys[ref]?{provider:"openai",baseUrl:state.keys[ref].baseUrl,key}:undefined};
 const reset=async()=>{release?.();release=undefined;stall=undefined;state=missing;m.useVault(vault);m.forgetAnswers();await m.refreshKeys();lists=0;calls=0;};
 const block=()=>{stall=new Promise(r=>release=r)};
 const unjam=()=>{release?.();release=undefined;stall=undefined};
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const observe=p=>p.then(value=>({value}),error=>({error}));
 const check=async(label,fn)=>{try{await fn();passed++;console.log("PASS",label);}catch(e){failed++;console.log("FAIL",label,e.message)}finally{unjam();await sleep(20)}};
 const tag=()=>String(++seq);
 const request=(kind,signal)=>kind==="batch"?m.translateBatch("fixture",[{id:tag(),text:"A new test message"},{id:tag(),text:"A second test message"}],()=>{},signal,true):m.translate(kind,"Another fixture sentence "+tag(),"",false,signal,true);
 const deadline=async(p,ms)=>{let timer;try{return await Promise.race([p,new Promise(r=>timer=setTimeout(()=>r({timeout:true}),ms))])}finally{clearTimeout(timer)}};
 m.useNet(async req=>{calls++;assert.equal(new URL(req.url).origin,"https://fixture.invalid");const body=JSON.parse(req.body);const content=body.messages.at(-1).content.includes("=== 1")?"=== 1 ===\n[en] первый перевод\n=== 2 ===\n[en] второй перевод":"[en] тестовый перевод";return {status:200,data:JSON.stringify({choices:[{message:{content},finish_reason:"stop"}]}),header:()=>null};});
 for(const kind of ["sent","batch"]){
   await reset();await check(kind+" cancelled within 200ms despite stalled list",async()=>{block();state=right;const c=new AbortController();const p=observe(request(kind,c.signal));await sleep(25);c.abort();const result=await deadline(p,200);assert.match(result.error?.message??"pending",/cancelled/i);assert.equal(calls,0);unjam();await sleep(50);assert.equal(calls,0);});
   await reset();await check(kind+" stalled list refuses inside 2.5s, late success never sends",async()=>{block();state=right;const p=observe(request(kind));const result=await deadline(p,2500);assert.match(result.error?.message??"pending",/No API key set/i);assert.equal(calls,0);unjam();await sleep(50);assert.equal(calls,0);await request(kind);assert.equal(calls,1);});
 }
 await reset();await check("parallel deliberate requests share exactly one list; cancel one only",async()=>{block();state=right;const c=new AbortController();const p=observe(request("sent",c.signal)),q=observe(request("received"));await sleep(25);c.abort();assert.match((await deadline(p,200)).error?.message??"pending",/cancelled/i);assert.equal(lists,1);unjam();assert.ok((await deadline(q,500)).value?.text);assert.equal(calls,1);assert.equal(lists,1);});
 await reset();await check("stalled list does not stack new requests; independently cancel all",async()=>{block();const controllers=Array.from({length:8},()=>new AbortController());const p=controllers.map(c=>observe(request("received",c.signal)));await sleep(25);controllers.forEach(c=>c.abort());const result=await deadline(Promise.all(p),200);assert.ok(Array.isArray(result)&&result.every(r=>/cancelled/i.test(r.error?.message)));assert.equal(lists,1);assert.equal(calls,0);});
 await reset();await check("late list from former vault cannot permit wrong-origin key",async()=>{block();state=right;const p=observe(request("received"));await sleep(25);const different={...vault,list:async()=>wrong,reveal:async()=>({provider:"openai",baseUrl:wrong.keys[ref].baseUrl,key})};m.useVault(different);await m.refreshKeys();unjam();const result=await deadline(p,500);assert.match(result.error?.message??"pending",/No API key set/i);assert.equal(calls,0);});
 await reset();await check("later explicit request cannot stack a second list while first is stalled",async()=>{block();state=right;const first=await deadline(observe(request("sent")),2500);assert.match(first.error?.message??"pending",/No API key set/i);const second=await deadline(observe(request("received")),2500);assert.match(second.error?.message??"pending",/No API key set/i);assert.equal(lists,1);assert.equal(calls,0);unjam();await sleep(50);assert.equal(calls,0);await request("received");assert.equal(calls,1);assert.equal(lists,1);});
}finally{await rm(out,{recursive:true,force:true});}
console.log(passed+" passed, "+failed+" failed");process.exitCode=failed?1:0;
