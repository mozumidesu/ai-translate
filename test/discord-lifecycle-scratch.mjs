import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const esbuild=createRequire(import.meta.url)("esbuild"),root=new URL("../",import.meta.url).pathname;
const out=await mkdtemp(join(tmpdir(),"discord-entry-"));
let pass=0,fail=0;
try {
 await esbuild.build({stdin:{contents:`export {useHost} from "./core/host";export {useNet} from "./core/net";export {translate,translateBatch,forgetAnswers,wasCancelled,CANCELLED,isNotWorthTranslating,isJustAName,collectContext,scriptShare} from "./core/translate";export {keepPieces} from "./core/keep";export {useVault,refreshKeys,credentialTag} from "./core/vault";`,loader:"ts",resolveDir:root},bundle:true,format:"esm",platform:"neutral",outfile:join(out,"bundle.mjs")});
 const core=await import(join(out,"bundle.mjs"));
 const src=readFileSync(join(root,"index.tsx"),"utf8");
 const slice=(a,b)=>{const i=src.indexOf(a),j=src.indexOf(b,i);assert.ok(i>=0&&j>i);return src.slice(i,j);};
 const code=esbuild.transformSync(slice("function getMessageContent(","const messageCtxPatch:")+slice("const inFlight = new Set<string>();","// --- plugin ---")+"\nconst lifecycle = {"+slice("    start() {","    flux: {")+"};",{loader:"ts"}).code;
 const base="https://fixture.invalid/v1",key="fixture-only-key-1234",ref="one:openai";
 const prefs={providerSlots: JSON.stringify([{id:"one",provider:"openai",keys:{},models:{openai:"fixture"},baseUrls:{openai:base}}]),receivedLanguage:"Russian",sentLanguage:"Russian",glossary:"",extraInstructions:"",gender:"unset",formality:"match",locale:"en",useContext:false,fallbackProvider:"none",aiLearn:false,onError:"hold",showOriginal:false};
 core.useHost({config:()=>prefs,set:()=>{},recent:()=>[],meId:()=>"reader",notice:()=>{}});
 const missing={keys:{},protection:"browser"},right={keys:{[ref]:{provider:"openai",baseUrl:base,hint:"1234",credential:await core.credentialTag(key,ref)}},protection:"browser"};
 let state,lists=0,calls=0,learned=[],notes=[],shown,seq=0,delay,release,netDelay,netRelease;
 const vault={list:async()=>{lists++;if(delay)await delay;return state},save:async()=>state,forget:async()=>state,reveal:async()=>state.keys[ref]?{provider:"openai",baseUrl:base,key}:undefined};
 const reset=async()=>{release?.();netRelease?.();netDelay=undefined;netRelease=undefined;delay=undefined;release=undefined;state=missing;lists=0;calls=0;notes=[];learned=[];shown=new Map();prefs.aiLearn=false;core.useVault(vault);core.forgetAnswers();await core.refreshKeys();lists=0;state=right;};
 core.useNet(async req=>{calls++;if(netDelay)await netDelay;assert.equal(new URL(req.url).origin,"https://fixture.invalid");assert.equal(req.headers.Authorization,"Bearer "+key);const body=JSON.parse(req.body);const content=body.messages.at(-1).content.includes("=== 1")?"=== 1 ===\n[en] первый перевод\n=== 2 ===\n[en] второй перевод":"[en] тестовый перевод";return {status:200,data:JSON.stringify({choices:[{message:{content},finish_reason:"stop"}]}),header:()=>null};});
 function handlers(){
  const message=(id)=>({id,channel_id:"fixture",content:"Synthetic sentence "+id,author:{id:"writer",username:"Other"}});
  const document=new EventTarget();
  const inputs={
    translate:core.translate,translateBatch:core.translateBatch,showUnderMessage:(id,r,content)=>shown.set(id,{...r,content}),notify:(e)=>notes.push(e),UserStore:{getCurrentUser:()=>({id:"reader"})},
    collectContext:()=>"",explanationIdentity:(...a)=>JSON.stringify(a),translationIdentity:(...a)=>JSON.stringify(a),
    isJustAName:()=>false,belowToTranslate:()=>[{id:"fixture-a",text:"A first synthetic English note"},{id:"fixture-b",text:"A second synthetic English note"}],
    shownTranslations:shown,wasCancelled:core.wasCancelled,MessageStore:{getMessage:()=>undefined},hideUnderMessage:id=>shown.delete(id),
    settings:{store:prefs},isChannelEnabled:()=>true,isNotWorthTranslating:core.isNotWorthTranslating,keepPieces:core.keepPieces,
    looksLikeOwnAttempt:()=>prefs.aiLearn,scriptShare:()=>true,document,notify: e=>notes.push(e),t:x=>x,CANCELLED:core.CANCELLED,
    splitCorrection:text=>({native:text,why:"fixture"}),sameMessage:()=>false,changedWords:()=>[],keepCorrection:entry=>learned.push(entry),correctionListeners:new Set(),expectSend:()=>{},migrateSettings:()=>{},setUpKeys:()=>{},scheduleUpdateCheck:()=>{},cancelUpdateCheck:()=>{},watchSends:()=>{},unwatchSends:()=>{},MessageActions:{}
  };
  return new Function(...Object.keys(inputs),code+"\nreturn {translateMessage,explainMessage,translateBelow,askForCorrection,translateOutgoing,sourceChanged,forgetTranslation,lifecycle};")(...Object.values(inputs));
 }
 const check=async(label,fn)=>{try{await fn();pass++;console.log("PASS",label);}catch(e){fail++;console.log("FAIL",label,e.stack);}};
 const message=()=>({id:"m"+(++seq),channel_id:"fixture",content:"A new synthetic English sentence "+seq,author:{id:"writer",username:"Other"}});
 const begin=()=>{delay=new Promise(r=>release=r);};
 const unblock=()=>{release();delay=undefined;release=undefined;};
 const waitList=async()=>{for(let i=0;i<100&&!lists;i++)await new Promise(r=>setTimeout(r,5));assert.equal(lists,1);};
 const obsolete=(h,m,action)=>action==="delete"?h.forgetTranslation(m.id):h.sourceChanged({message:{...m,content:m.content+" edited"}});
 for(const name of ["translateMessage","explainMessage","askForCorrection","translateBelow","translateOutgoing"]){
  await reset();await check(name+" starts no provider after plugin stop",async()=>{
    const h=handlers(),m=message();h.lifecycle.start();begin();
    const p=name==="askForCorrection"?h.askForCorrection("fixture",m.content,true,m):name==="translateOutgoing"?h.translateOutgoing("fixture",m):h[name](m);
    const original=m.content;await waitList();h.lifecycle.stop();unblock();const result=await p;if(name==="translateOutgoing"){assert.deepEqual(result,{cancel:true});assert.equal(m.content,original);}
    assert.equal(calls,0);assert.equal(learned.length,0);assert.equal(shown.size,0);
  });
 }
 await reset();await check("stop/restart and fresh click same text uses only new operation",async()=>{
  const h=handlers(),m=message();h.lifecycle.start();begin();const p=h.translateMessage(m);await waitList();h.lifecycle.stop();h.lifecycle.start();let settled=false;const q=h.translateMessage(m).finally(()=>{settled=true;});await new Promise(r=>setTimeout(r,10));assert.equal(settled,false);unblock();await Promise.all([p,q]);
  assert.equal(calls,1);assert.equal(shown.size,1);
 });
 await reset();await check("old batch completion cannot unlock a new batch after restart",async()=>{
  const h=handlers();h.lifecycle.start();begin();const p=h.translateBelow(message());await waitList();h.lifecycle.stop();h.lifecycle.start();
  netDelay=new Promise(r=>netRelease=r);let settled=false;const q=h.translateBelow(message()).finally(()=>{settled=true;});await new Promise(r=>setTimeout(r,10));assert.equal(settled,false);unblock();
  await p;for(let i=0;i<100&&!calls;i++)await new Promise(r=>setTimeout(r,5));assert.equal(calls,1);
  await h.translateBelow(message());assert.equal(calls,1);netRelease();netDelay=undefined;netRelease=undefined;await q;assert.equal(shown.size,2);
 });
}finally{await rm(out,{recursive:true,force:true});}
console.log(pass+" passed, "+fail+" failed");process.exitCode=fail?1:0;
