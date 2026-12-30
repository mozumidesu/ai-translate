import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import {tmpdir} from "node:os";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const esbuild=require("esbuild");
const root=new URL("../",import.meta.url).pathname,out=await mkdtemp(join(tmpdir(),"late-key-"));
let passed=0, failed=0;
try {
 await esbuild.build({stdin:{contents:`export {useHost} from "./core/host";export {useNet} from "./core/net";export {translate,translateBatch,forgetAnswers} from "./core/translate";export {useVault,refreshKeys,credentialTag} from "./core/vault";`,loader:"ts",resolveDir:root},bundle:true,format:"esm",platform:"neutral",outfile:join(out,"bundle.mjs")});
 const m=await import(join(out,"bundle.mjs"));
 const URL="https://fixture.invalid/v1", KEY="fixture-only-key-1234", REF="one:openai";
 const config={providerSlots: JSON.stringify([{id:"one",provider:"openai",keys:{},models:{openai:"fixture"},baseUrls:{openai:URL}}]),receivedLanguage:"Russian",sentLanguage:"Russian",glossary:"",extraInstructions:"",gender:"unset",formality:"match",locale:"en",useContext:false,fallbackProvider:"none"};
 m.useHost({config:()=>config,set:()=>{},recent:()=>[],meId:()=>undefined,notice:()=>{}});
 let lists=0,calls=[],state,delay,seq=0,failList=false;
 const metadata=async(baseUrl)=>({keys:{[REF]:{provider:"openai",baseUrl,hint:"1234",credential:await m.credentialTag(KEY,REF)}},protection:"browser"});
 const missing={keys:{},protection:"browser"},right=await metadata(URL),wrong=await metadata("https://wrong.invalid/v1");
 const vault={list:async()=>{lists++;if(delay)await delay;if(failList)throw Error("fixture list failed");return state;},save:async()=>state,forget:async()=>state,reveal:async()=>state.keys[REF] ? {provider:"openai",baseUrl:state.keys[REF].baseUrl,key:KEY}:undefined};
 const reset=async()=>{m.forgetAnswers();state=missing;delay=undefined;failList=false;m.useVault(vault);await m.refreshKeys();lists=0;calls=[];};
 m.useNet(async req=>{const body=JSON.parse(req.body);calls.push(req);assert.equal(new globalThis.URL(req.url).origin,"https://fixture.invalid");assert.equal(req.headers.Authorization,"Bearer "+KEY);
 const source=body.messages.at(-1).content;const result=source.includes("=== 1")?"=== 1 ===\n[en] первый перевод\n=== 2 ===\n[en] второй перевод":"[en] тестовый перевод";
 return {status:200,data:JSON.stringify({choices:[{message:{content:result},finish_reason:"stop"}]}),header:()=>null};});
 const send=(kind,signal)=>m.translate(kind,"A synthetic fixture message "+(++seq),"",false,signal,true);
 const expectMissing=async(p)=>{await assert.rejects(p,/No API key set/i);assert.equal(calls.length,0);};
 const check=async(label,fn)=>{try {await fn();passed++;console.log("PASS",label);}catch(e){failed++;console.log("FAIL",label,e.stack);}};
 for(const kind of ["sent","received","explain","correct"]){
  await reset();await check(kind+" absent key refuses",()=>expectMissing(send(kind)));
  state=wrong;await check(kind+" late wrong-origin refuses",()=>expectMissing(send(kind)));
  state=right;await check(kind+" late same-origin succeeds without event",async()=>{const r=await send(kind);assert.ok(r.text);assert.equal(calls.length,1);assert.equal(lists,3);});
 }
 const batch=async(signal)=>{const shown=[];await m.translateBatch("fixture",[{id:"fixture-1",text:"first synthetic English note"},{id:"fixture-2",text:"second synthetic English note"}],(id,r)=>shown.push([id,r.text]),signal,true);return shown;};
 await reset();await check("batch absent key refuses",()=>expectMissing(batch()));
 state=wrong;await check("batch wrong-origin refuses",()=>expectMissing(batch()));
 state=right;await check("batch late same-origin one request and two IDs",async()=>{assert.deepEqual(await batch(),[["fixture-1","первый перевод"],["fixture-2","второй перевод"]]);assert.equal(calls.length,1);assert.equal(lists,3);});
 for (const kind of ["sent","received","explain","correct"]) {
   await reset();state=right;
   await check(kind+" default caller does not refresh or start a new transport",async()=>{
     await expectMissing(m.translate(kind,"Implicit fixture sentence "+(++seq)));assert.equal(lists,0);
   });
 }
 await reset();state=right;await check("default batch does not refresh or start a transport",async()=>{
   await expectMissing(m.translateBatch("fixture",[{id:"fixture-default",text:"A new test note"}],()=>{}));assert.equal(lists,0);
 });
 await reset();state=right;await check("automatic correction still works with a known key",async()=>{
   await m.refreshKeys();lists=0;await m.translate("correct","A correction with known key "+(++seq));assert.equal(calls.length,1);assert.equal(lists,0);
 });
 await reset();await check("known key doesn't refresh on ordinary request",async()=>{state=right;await m.refreshKeys();lists=0;await send("received");assert.equal(lists,0);assert.equal(calls.length,1);});
 await reset();await check("local fenced text needs no list or provider",async()=>{assert.equal((await m.translate("sent","\\ok\\")).text,"ok");assert.equal(lists,0);assert.equal(calls.length,0);});
 await reset();await check("list failure stays missing-key refusal",async()=>{failList=true;await expectMissing(send("sent"));assert.equal(lists,1);});
 for(const kind of ["sent","batch"]){
   await reset();await check(kind+" cancellation during delayed list does not send",async()=>{let finish;delay=new Promise(r=>finish=r);state=right;const controller=new AbortController();const task=kind==="batch"?batch(controller.signal):send(kind,controller.signal); const outcome=task.then(()=>({ok:true}),error=>({ok:false,error}));await new Promise(r=>setTimeout(r,20));controller.abort();finish();const result=await outcome;assert.equal(result.ok,false);assert.match(result.error.message,/cancelled/i);assert.equal(calls.length,0);assert.equal(lists,1);});
 }
 await reset();await check("two explicit requests while same key is being saved both recover",async()=>{let finish;delay=new Promise(r=>finish=r);state=right;const one=send("received").then(r=>({ok:true,r}),error=>({ok:false,error}));const two=send("sent").then(r=>({ok:true,r}),error=>({ok:false,error}));await new Promise(r=>setTimeout(r,20));finish();const results=await Promise.all([one,two]);assert.ok(results.every(x=>x.ok&&x.r.text));assert.equal(calls.length,2);assert.ok(lists>=1&&lists<=2);});
 await reset();await check("missing primary retains prior refusal even with configured backup",async()=>{const original=config.providerSlots;try {const slots=JSON.parse(original);slots.push({...slots[0],id:"backup"});config.providerSlots=JSON.stringify(slots);state={keys:{"backup:openai":right.keys[REF]},protection:"browser"};await m.refreshKeys();lists=0;failList=true;const originalReveal=vault.reveal;vault.reveal=async ref=>ref==="backup:openai"?{provider:"openai",baseUrl:URL,key:KEY}:originalReveal(ref);try {await expectMissing(send("received"));} finally {vault.reveal=originalReveal;}}finally{config.providerSlots=original;}});
}finally{await rm(out,{recursive:true,force:true});}
console.log(passed+" passed, "+failed+" failed");process.exitCode=failed?1:0;
