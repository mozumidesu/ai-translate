/*
 * AI Translate — after Escape a provider's current answer is still counted,
 * but no retry is made. Actual core and providers, fake transport only.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { isAbsolute,join,resolve } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
const root=process.argv[2]?resolve(process.argv[2]):fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(join(root,'test','bare.mjs'));
const compiler=process.env.ESBUILD;
const esbuild=require(compiler?(isAbsolute(compiler)?compiler:resolve(root,compiler)):'esbuild');
const out=await mkdtemp(join(tmpdir(),'ait-stop-retry-'));let pass=0,fail=0;
try {
 await esbuild.build({stdin:{contents:'export {sendChat} from "./core/providers"; export {useNet} from "./core/net"; export {useHost} from "./core/host"; export {translate,wasCancelled,forgetAnswers} from "./core/translate";',resolveDir:root,loader:'ts'},bundle:true,format:'esm',platform:'neutral',outfile:join(out,'core.mjs')});
 const core=await import(pathToFileURL(join(out,'core.mjs')).href);
 const payload=JSON.stringify({provider:'openai',apiKey:'fake',model:'fake',baseUrl:'https://fake.invalid/v1',system:'fixture',text:'words',thinkingLevel:'low'});
 const hdr=name=>({'x-ratelimit-limit-tokens':'1000','x-ratelimit-remaining-tokens':'2','x-ratelimit-reset-tokens':'1s'}[name]??null);
 const response=(status,data='{}',header=hdr)=>({status,data,header});
 const test=async(name,fn)=>{try {await fn();pass++;console.log('PASS',name)}catch(e){fail++;console.log('FAIL',name,e.message)}};
 for(const [status,body] of [[503,'{}'],[-1,'offline'],[429,'{"code":1305}'],[403,'<html>Forbidden</html>'],[400,'{"error":"reasoning not supported"}'],[400,'{"error":"temperature not supported"}'],[200,'ok']]) await test('abort while first '+status+' response in flight '+body,async()=>{
  const stop=new AbortController();let calls=0;
  const result=await core.sendChat(async req=>{calls++;assert.notEqual(req.signal,stop.signal);if(calls===1){stop.abort();return response(status,body)}return response(200,'extra',()=>null)},payload,stop.signal);
  assert.equal(calls,1);assert.equal(result.status,status);assert.equal(result.data,body);if(status!==-1)assert.deepEqual(result.budget,{limit:1000,remaining:2,refillMs:1000});
 });
 await test('abort before first send does not contact provider',async()=>{const stop=new AbortController();stop.abort();let calls=0;await core.sendChat(async()=>{calls++;return response(200)},payload,stop.signal);assert.equal(calls,0)});
 await test('abort during first 400ms retry pause',async()=>{const stop=new AbortController();let calls=0;const task=core.sendChat(async()=>{calls++;return response(calls===1?503:200)},payload,stop.signal);setTimeout(()=>stop.abort(),50);const result=await task;assert.equal(calls,1);assert.equal(result.status,503)});
 await test('normal temporary failure still makes three calls',async()=>{let calls=0;const result=await core.sendChat(async()=>{calls++;return response(calls===3?200:503)},payload);assert.equal(calls,3);assert.equal(result.status,200)});
 await test('real core + browser bridge cancels retry and observes prior budget',async()=>{const settings={provider:'openai',openaiApiKey:'fixture',openaiModel:'other-core-test',baseUrl:'https://other.invalid/v1',sentLanguage:'Russian',receivedLanguage:'Russian',locale:'en',glossary:'',extraInstructions:'',gender:'unset',formality:'match',useContext:false,fallbackProvider:'none'};const notices=[];core.useHost({config:()=>settings,set:()=>{},recent:()=>[],meId:()=>undefined,notice:text=>notices.push(text)});core.forgetAnswers();let calls=0;const control=new AbortController();core.useNet(async ()=>{calls++;if(calls===1){control.abort();return response(503,'{}',name=>({'x-ratelimit-limit-tokens':'100000','x-ratelimit-remaining-tokens':'0','x-ratelimit-reset-tokens':'60s'}[name]??null))}return response(200,JSON.stringify({choices:[{message:{content:'[en] новый ответ'},finish_reason:'stop'}]}),()=>null)});await assert.rejects(core.translate('sent','hello, how are you today?','',false,control.signal),core.wasCancelled);assert.equal(calls,1);const next=await core.translate('sent','another distinct test sentence');assert.equal(next.text,'новый ответ');assert.equal(calls,2);assert.ok(notices.some(text=>text.includes('at its limit')),String(notices))});
 console.log(`${pass} passed, ${fail} failed`);process.exitCode=fail?1:0;
}finally{await rm(out,{recursive:true,force:true})}
