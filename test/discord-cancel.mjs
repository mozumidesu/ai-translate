/*
 * AI Translate — Escape must hold an outgoing message, even while the provider
 * is answering. Actual core and Discord handler, fake network or native bridge.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const given=process.argv.slice(2).find(arg=>arg!=="--native");
const root=given?resolve(given):fileURLToPath(new URL("../",import.meta.url));
const require=createRequire(join(root,"test","bare.mjs"));
const compiler=process.env.ESBUILD;
const esbuild=require(compiler?(isAbsolute(compiler)?compiler:resolve(root,compiler)):"esbuild");
const out=await mkdtemp(join(tmpdir(),"ait-cancel-"));
let passed=0, failed=0;
try {
 await esbuild.build({stdin:{contents:
  'export {useHost} from "./core/host"; export {useNet} from "./core/net"; export {settlingKeys} from "./core/vault"; export {translate,forgetAnswers,wasCancelled,CANCELLED,isNotWorthTranslating,isJustAName,collectContext,scriptShare} from "./core/translate"; export {keepPieces} from "./core/keep";',
  loader:"ts",resolveDir:root},bundle:true,format:"esm",platform:"neutral",outfile:join(out,"core.mjs")});
 const core=await import(pathToFileURL(join(out,"core.mjs")).href);
 const src=readFileSync(join(root,"index.tsx"),"utf8");
 const first=src.indexOf("const inFlight = new Set<string>();"),last=src.indexOf("// --- plugin ---",first);
 assert.ok(first>=0&&last>first);
 const body=esbuild.transformSync(src.slice(first,last),{loader:"ts"}).code;
 const names=["translate","settings","isChannelEnabled","isNotWorthTranslating","keepPieces","isJustAName","collectContext","looksLikeOwnAttempt","scriptShare","document","rememberOriginal","notify","t","wasCancelled","CANCELLED"];
 const create=new Function(...names,body+"\nreturn translateOutgoing");
 const prefs={provider:"openai",openaiApiKey:"fake",openaiModel:"m",baseUrl:"https://fake.invalid/v1",sentLanguage:"Russian",receivedLanguage:"Russian",locale:"en",glossary:"",extraInstructions:"",gender:"unset",formality:"match",useContext:false,fallbackProvider:"none",aiLearn:false,onError:"hold"};
 core.useHost({config:()=>prefs,set:()=>{},recent:()=>[],meId:()=>undefined,notice:()=>{}});
 let pending=[],calls=0,notes=[],originals=[];
 const deferredRequest=()=>{calls++;return new Promise(resolve=>pending.push(resolve));};
 if(process.argv.includes("--native")){
  globalThis.VencordNative={pluginHelpers:{"AI Translate":{makeAiTranslateRequest:deferredRequest}}};
 }else core.useNet(deferredRequest);
 const document=new EventTarget();
 const escape=()=>{const e=new Event("keydown");Object.defineProperty(e,"key",{value:"Escape"});document.dispatchEvent(e);};
 const handler=create(core.translate,{store:prefs},()=>true,core.isNotWorthTranslating,core.keepPieces,core.isJustAName,core.collectContext,()=>false,core.scriptShare,document,(...x)=>originals.push(x),(...x)=>notes.push(x),x=>x,core.wasCancelled,core.CANCELLED);
 const answer=(value="привет, как дела?")=>({status:200,data:JSON.stringify({choices:[{message:{content:"[en] "+value},finish_reason:"stop"}]}),header:()=>null});
 const refusal={status:401,data:"{}",header:()=>null};
 const reset=()=>{pending=[];calls=0;notes=[];originals=[];prefs.onError="hold";core.forgetAnswers();};
 async function until(n){for(let i=0;pending.length<n&&i<200;i++)await new Promise(r=>setTimeout(r,5));assert.equal(pending.length,n);}
 async function check(name,run){try{await run();passed++;console.log("PASS",name)}catch(e){failed++;console.log("FAIL",name,e.message)}}
 const prompt="hello, how are you today?";
 const promiseState=async promise=>Promise.race([promise,new Promise(r=>setTimeout(()=>r("still-pending"),60))]);
 await check("Escape during in-flight provider success keeps the original text",async()=>{
  reset();const m={content:prompt};const req=handler("chat",m);await until(1);escape();const immediate=await promiseState(req);pending.shift()(answer());const completed=await req;
  assert.deepEqual(completed,{cancel:true});assert.equal(m.content,prompt);assert.deepEqual(notes,[["message.cancelled","message"]]);assert.equal(originals.length,0);assert.deepEqual(immediate,{cancel:true});
 });
 await check("Escape during in-flight provider failure overrides sendAsTyped",async()=>{
  reset();prefs.onError="sendAsTyped";const m={content:prompt};const req=handler("chat",m);await until(1);escape();const immediate=await promiseState(req);pending.shift()(refusal);const completed=await req;
  assert.deepEqual(completed,{cancel:true});assert.equal(m.content,prompt);assert.deepEqual(notes,[["message.cancelled","message"]]);assert.equal(originals.length,0);assert.deepEqual(immediate,{cancel:true});
 });
 await check("Escape during deferred key init releases immediately; no provider call",async()=>{
  reset();let ready;core.settlingKeys(new Promise(r=>ready=r));const m={content:prompt};const req=handler("chat",m);escape();const immediate=await promiseState(req);ready();const completed=await req;
  assert.deepEqual(completed,{cancel:true});assert.equal(calls,0);assert.deepEqual(immediate,{cancel:true});assert.equal(m.content,prompt);
 });
 await check("ordinary send is translated without an unverified original cache",async()=>{
  reset();const m={content:prompt};const req=handler("chat",m);await until(1);pending.shift()(answer());assert.equal(await req,undefined);assert.equal(m.content,"привет, как дела?");assert.equal(originals.length,0);assert.deepEqual(notes,[]);
 });
 await check("Escape does not cache a late answer for a retry",async()=>{
  reset();const m={content:prompt};const req=handler("chat",m);await until(1);escape();pending.shift()(answer());await req;await new Promise(r=>setImmediate(r));
  const retry={content:prompt};const again=handler("chat",retry);await until(1);pending.shift()(answer("новый ответ"));assert.equal(await again,undefined);assert.equal(retry.content,"новый ответ?");assert.equal(calls,2);
 });
 await check("a duplicate Enter is held; cancellation permits a new send before the old reply",async()=>{
  reset();const old={content:prompt};const req=handler("chat",old);await until(1);
  const duplicate={content:prompt};assert.deepEqual(await handler("chat",duplicate),{cancel:true});assert.equal(calls,1);
  escape();const immediate=await promiseState(req);
  if(immediate==="still-pending"){pending.shift()(answer());await req;assert.fail("old send did not release promptly");}
  assert.deepEqual(immediate,{cancel:true});
  const retry={content:prompt};const again=handler("chat",retry);await until(2);
  pending[1](answer("новый ответ?"));assert.equal(await again,undefined);
  pending[0](answer());await new Promise(r=>setImmediate(r));
  assert.equal(old.content,prompt);assert.equal(retry.content,"новый ответ?");assert.equal(originals.length,0);
 });
 await check("already cancelled core calls, even local-only, cannot be mistaken for success",async()=>{
  reset();const stop=new AbortController();stop.abort();
  await assert.rejects(core.translate("sent","\\ok\\","",false,stop.signal),core.wasCancelled);
  assert.equal(calls,0);
 });
 for(const mode of ["hold","sendAsTyped"]) await check("ordinary provider refusal still respects "+mode,async()=>{
  reset();prefs.onError=mode;const m={content:prompt};const req=handler("chat",m);await until(1);pending.shift()(refusal);
  assert.deepEqual(await req,mode==="hold"?{cancel:true}:undefined);assert.equal(m.content,prompt);assert.equal(notes.length,1);assert.equal(notes[0][1],"failure");
 });
 console.log(passed+" passed, "+failed+" failed");process.exitCode=failed?1:0;
}finally{await rm(out,{recursive:true,force:true})}
