/*
 * AI Translate — cache and quota isolation when providers or API addresses change.
 * Actual core with fake Net and Host; all addresses and keys are fixtures.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const compiler = process.env.ESBUILD;
const esbuild = require(compiler ? (isAbsolute(compiler) ? compiler : resolve(root, compiler)) : 'esbuild');
const out=await mkdtemp(join(tmpdir(),'ait-route-'));
await esbuild.build({stdin:{contents:
  'export {useHost} from "./core/host"; export {useNet} from "./core/net"; export {translate,translateBatch,forgetAnswers,explanationIdentity} from "./core/translate";',
  loader:'ts',resolveDir:root},bundle:true,format:'esm',platform:'neutral',outfile:join(out,'core.mjs'),logLevel:'error'});
const {useHost,useNet,translate,translateBatch,forgetAnswers,explanationIdentity}=await import(pathToFileURL(join(out,'core.mjs')).href);
const settings={provider:'openai',openaiApiKey:'fake-key',openaiModel:'same-model',baseUrl:'https://first.invalid/v1',
  sentLanguage:'Russian',receivedLanguage:'Russian',locale:'en',glossary:'',extraInstructions:'',gender:'unset',
  formality:'match',useContext:false,fallbackProvider:'none'};
useHost({config:()=>settings,set:()=>{},recent:()=>[],meId:()=>undefined,notice:()=>{}});
const first='https://first.invalid/v1',second='https://second.invalid/v1';
const seen=[];let pass=0,fail=0,mode='normal',gate=[];
function route(url){return url.startsWith(first)?'первый':url.startsWith(second)?'второй':'другой';}
const completion=text=>({status:200,data:JSON.stringify({choices:[{message:{content:text},finish_reason:'stop'}]}),header:()=>null});
useNet(async req=>{
 seen.push(req.url);
 const reqBody=JSON.parse(req.body), text=reqBody.messages?.[1]?.content??'';
 const headers=[...text.matchAll(/^=== (\d+).*===$/gm)];
 const prefix=mode==="collision-other" ? "второй" : mode==="fallback-model" && reqBody.model==="changed-model" ? "новый" : route(req.url);
 if((mode==="fallback" || mode==="fallback-model") && req.url.includes("api.groq.com"))
   return {status:503,data:JSON.stringify({error:{message:"temporary failure"}}),header:()=>null};
 if((mode==="daily" || mode==="late-daily") && req.url.startsWith(first)) {
   const error={status:429,data:JSON.stringify({error:{message:"tokens per day TPD. Please try again in 10m"}}),header:()=>null};
   return mode==="late-daily" ? new Promise(resolve=>gate.push(()=>resolve(error))) : error;
 }
 if(req.url.startsWith("not-a-url")) return {status:400,data:"{}",header:()=>null};
 const value=headers.length?headers.map(h=>'=== '+h[1]+' ===\n[en] '+prefix+' ответ').join('\n'):'[en] '+prefix+' ответ';
 if(mode==='deferred') return new Promise(resolve=>gate.push(()=>resolve(completion(value))));
 if(mode==='batch-switch'&&seen.length===1)settings.baseUrl=second;
 return completion(value);
});
function clean(){forgetAnswers();seen.length=0;settings.baseUrl=first;delete settings.providerSlots;mode='normal';}
async function test(name,f){try{await f();pass++;console.log('PASS',name)}catch(e){fail++;console.log('FAIL',name,e.message)}}
const setSlot=url=>settings.providerSlots=JSON.stringify([{id:'main',provider:'openai',keys:{openai:'fake-key'},models:{openai:'same-model'},baseUrls:{openai:url}}]);
const until=async n=>{for(let i=0;gate.length<n&&i<100;i++)await new Promise(r=>setTimeout(r,5));assert.equal(gate.length,n)};
await test("pending explanation identity changes with routes, wording and context, contains no keys",async()=>{
 clean();
 const text="a message with a pending explanation";
 const before=explanationIdentity(text,"one conversation");
 assert.equal(before,explanationIdentity(text,"one conversation"));
 assert.ok(!before.includes("fake-key"));
 settings.baseUrl=first+"/";
 assert.equal(before,explanationIdentity(text,"one conversation"));
 settings.baseUrl=second;
 assert.notEqual(before,explanationIdentity(text,"one conversation"));
 settings.baseUrl=first;
 settings.openaiModel="different-model";
 assert.notEqual(before,explanationIdentity(text,"one conversation"));
 settings.openaiModel="same-model";
 assert.notEqual(before,explanationIdentity(text,"another conversation"));
 settings.extraInstructions="another instruction";
 assert.notEqual(before,explanationIdentity(text,"one conversation"));
 settings.extraInstructions="";
 const backup={id:"backup",provider:"groq",keys:{groq:"fake-backup-key"},models:{groq:"another-model"}};
 const primary={id:"main",provider:"openai",keys:{openai:"fake-key"},models:{openai:"same-model"},baseUrls:{openai:first}};
 settings.providerSlots=JSON.stringify([primary,backup]);
 const withBackup=explanationIdentity(text,"one conversation");
 assert.notEqual(withBackup,before);assert.ok(!withBackup.includes("fake-backup-key"));
 assert.equal(seen.length,0);
 clean();
});
for(const kind of ['sent','received','explain','correct']){
 await test(kind+' same route repeats, switch makes new call',async()=>{
  clean();
  const typed='a separate test message '+kind;
  const a=await translate(kind,typed);
  const b=await translate(kind,typed);
  assert.deepEqual(b,a);assert.equal(seen.length,1);
  settings.baseUrl=second;
  const c=await translate(kind,typed);
  assert.notDeepEqual(c,a);assert.equal(seen.length,2);assert.ok(seen[1].startsWith(second));
  settings.baseUrl=first;assert.deepEqual(await translate(kind,typed),a);assert.equal(seen.length,2);
 });
}
await test('modern slot changes route with same id/model',async()=>{
 clean();setSlot(first);const typed='a message with modern provider slots';
 const a=await translate('sent',typed);setSlot(second);const b=await translate('sent',typed);
 assert.notDeepEqual(b,a);assert.equal(seen.length,2);assert.ok(seen[1].startsWith(second));
});
await test('batch result and repeat are route-separated',async()=>{
 clean();const items=[{id:'1',text:'when can we meet'},{id:'2',text:'what time tomorrow'}];
 async function batch(){const shown={};await translateBatch('chat',items,(id,result)=>shown[id]=result.text);return shown;}
 const a=await batch();assert.deepEqual(await batch(),a);assert.equal(seen.length,1);
 settings.baseUrl=second;const b=await batch();assert.notDeepEqual(b,a);assert.equal(seen.length,2);assert.ok(seen[1].startsWith(second));
 settings.baseUrl=first;assert.deepEqual(await batch(),a);assert.equal(seen.length,2);
});
await test('single in-flight old result cannot poison new route',async()=>{
 clean();mode='deferred';gate=[];
 const typed='a message waiting for the first request';
 const a=translate('sent',typed);await until(1);
 settings.baseUrl=second;const b=translate('sent',typed);await until(2);
 gate[1]();gate[0]();const [one,two]=await Promise.all([a,b]);
 assert.notDeepEqual(one,two);assert.equal(seen.length,2);mode='normal';
 assert.deepEqual(await translate('sent',typed),two);assert.equal(seen.length,2);
 settings.baseUrl=first;assert.deepEqual(await translate('sent',typed),one);assert.equal(seen.length,2);
});
await test('second chunk after endpoint change must not poison first route cache',async()=>{
 clean();mode='batch-switch';
 const items=Array.from({length:16},(_,i)=>({id:String(i+1),text:'a distinct test message '+(i+17)}));
 const shown={};await translateBatch('chat',items,(id,result)=>shown[id]=result.text);
 assert.equal(seen.length,2);assert.ok(seen[0].startsWith(first)&&seen[1].startsWith(second));assert.match(shown['16'],/второй/);
 settings.baseUrl=first;mode='normal';
 const result=await translate('received',items[15].text);
 assert.match(result.text,/первый/);assert.equal(seen.length,3);
});

await test('trailing slash and cleaned whitespace are same endpoint',async()=>{
 clean();const text='a message under address formatting';
 const a=await translate('sent',text);
 settings.baseUrl='  '+first+'/  ';
 assert.deepEqual(await translate('sent',text),a);assert.equal(seen.length,1);
});
await test('invalid new address does not reuse old result',async()=>{
 clean();const text='a message under invalid endpoint test';
 await translate('sent',text);
 settings.baseUrl='not-a-url';
 await assert.rejects(()=>translate('sent',text));assert.equal(seen.length,2);
});

await test("changed backup Other endpoint must not reuse cached fallback result",async()=>{
 clean();mode="fallback";
 const backup=url=>({id:"backup-next",provider:"openai",keys:{openai:"fake-key"},models:{openai:"same-model"},baseUrls:{openai:url}});
 const main={id:"main-fallback",provider:"groq",keys:{groq:"fake-key"},models:{groq:"openai/gpt-oss-120b"}};
 settings.providerSlots=JSON.stringify([main,backup(first)]);
 const typed="a message whose primary provider failed";
 const a=await translate("sent",typed);assert.match(a.text,/первый/);
 assert.ok(seen.some(url=>url.startsWith(first)));
 const firstCalls=seen.length;
 settings.providerSlots=JSON.stringify([main,backup(second)]);
 const b=await translate("sent",typed);assert.match(b.text,/второй/);
 const secondCalls=seen.length;
 assert.ok(secondCalls>firstCalls);
 assert.ok(seen.slice(firstCalls).some(url=>url.startsWith(second)));
 assert.ok(!seen.slice(firstCalls).some(url=>url.startsWith(first)));
 assert.deepEqual(await translate("sent",typed),b);assert.equal(seen.length,secondCalls);
});
await test("daily limit on old Other endpoint does not block a different address",async()=>{
 clean();mode="daily";
 const slot=url=>({id:"daily-route-test",provider:"openai",keys:{openai:"fake-key"},models:{openai:"same-model"},baseUrls:{openai:url}});
 settings.providerSlots=JSON.stringify([slot(first)]);
 await assert.rejects(()=>translate("sent","a separate daily-limit request"));
 assert.equal(seen.length,1);
 await assert.rejects(()=>translate("sent","this old route should still be blocked"));
 assert.equal(seen.length,1);
 settings.providerSlots=JSON.stringify([slot(second)]);
 const newAnswer=await translate("sent","this new route should not be blocked");
 assert.match(newAnswer.text,/второй/);assert.equal(seen.length,2);
 settings.providerSlots=JSON.stringify([slot(first)]);
 await assert.rejects(()=>translate("sent","returning to the old route is still blocked"));
 assert.equal(seen.length,2);
});

await test("changed backup model with same endpoint does not reuse cached result",async()=>{
 clean();mode="fallback-model";
 const primary={id:"main-model-test",provider:"groq",keys:{groq:"fake-key"},models:{groq:"openai/gpt-oss-120b"}};
 const backup=model=>({id:"backup-model-test",provider:"openai",keys:{openai:"fake-key"},models:{openai:model},baseUrls:{openai:first}});
 const typed="a message whose backup model changes";
 settings.providerSlots=JSON.stringify([primary,backup("same-model")]);
 const a=await translate("sent",typed);assert.match(a.text,/первый/);
 const n=seen.length;
 settings.providerSlots=JSON.stringify([primary,backup("changed-model")]);
 const b=await translate("sent",typed);assert.match(b.text,/новый/);assert.ok(seen.length>n);
 const m=seen.length;assert.deepEqual(await translate("sent",typed),b);assert.equal(seen.length,m);
});
await test("unready backup does not invalidate a mainstream provider cache",async()=>{
 clean();
 const primary={id:"main-ready-test",provider:"groq",keys:{groq:"fake-key"},models:{groq:"openai/gpt-oss-120b"}};
 const backup={id:"backup-unready",provider:"openai",keys:{},models:{openai:"same-model"},baseUrls:{openai:first}};
 const typed="a message with no ready backup";
 settings.providerSlots=JSON.stringify([primary]);
 const a=await translate("sent",typed);assert.equal(seen.length,1);
 settings.providerSlots=JSON.stringify([primary,backup]);settings.baseUrl=second;
 assert.deepEqual(await translate("sent",typed),a);assert.equal(seen.length,1);
});
await test("switching the order of ready backups changes the cache route",async()=>{
 clean();mode="fallback";
 const primary={id:"main-order-test",provider:"groq",keys:{groq:"fake-key"},models:{groq:"openai/gpt-oss-120b"}};
 const backup=(id,url)=>({id,provider:"openai",keys:{openai:"fake-key"},models:{openai:"same-model"},baseUrls:{openai:url}});
 const aSlot=backup("order-a",first),bSlot=backup("order-b",second);
 const typed="a message with different fallback priority";
 settings.providerSlots=JSON.stringify([primary,aSlot,bSlot]);
 const a=await translate("sent",typed);assert.match(a.text,/первый/);
 settings.providerSlots=JSON.stringify([primary,bSlot,aSlot]);
 const b=await translate("sent",typed);assert.match(b.text,/второй/);
});


await test("late 429 on the old address only blocks that address",async()=>{
 clean();mode="late-daily";gate=[];
 const slot=url=>({id:"late-daily-route",provider:"openai",keys:{openai:"fake-key"},models:{openai:"same-model"},baseUrls:{openai:url}});
 settings.providerSlots=JSON.stringify([slot(first)]);
 const old=assert.rejects(translate("sent","a request whose old daily limit arrives later"));
 await until(1);
 settings.providerSlots=JSON.stringify([slot(second)]);
 assert.match((await translate("sent","a new address before old limit arrives")).text,/второй/);
 gate[0]();await old;
 assert.match((await translate("sent","a new address after old limit arrives")).text,/второй/);
 assert.equal(seen.length,3);
 settings.providerSlots=JSON.stringify([slot(first)]);
 await assert.rejects(()=>translate("sent","a request returning to the blocked address"));
 assert.equal(seen.length,3);
});


await test("literal separator in user settings and context cannot alias the cache key",async()=>{
 clean();
 const typed="a message whose conversation and glossary can contain separators";
 settings.glossary="first|second";
 const a=await translate("received",typed,"third");assert.match(a.text,/первый/);
 // Keep the provider, model, route and all other settings identical. The
 // concatenated '|' key was identical despite a different glossary/context.
 settings.glossary="first";
 mode="collision-other";
 const b=await translate("received",typed,"second|third");
 assert.match(b.text,/второй/);assert.equal(seen.length,2);
 assert.deepEqual(await translate("received",typed,"second|third"),b);assert.equal(seen.length,2);
 settings.glossary="first|second";mode="normal";
 assert.deepEqual(await translate("received",typed,"third"),a);assert.equal(seen.length,2);
 settings.glossary="";
});


await test("literal separator in source text cannot alias a different conversation",async()=>{
 clean();
 const firstText="a message with a structural separator|false||a different message";
 const secondText="a different message";
 const a=await translate("received",firstText,"context one");
 assert.match(a.text,/первый/);
 mode="collision-other";
 const b=await translate("received",secondText,"context one|false||a message with a structural separator");
 assert.match(b.text,/второй/);assert.equal(seen.length,2);
});

console.log(pass+' passed, '+fail+' failed');

await rm(out,{recursive:true,force:true});
process.exitCode=fail?1:0;
