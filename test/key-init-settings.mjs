/*
 * AI Translate — configuration changes during key initialization.
 * Actual core with a deferred fake vault and a fake provider; no network.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=process.argv[2]?resolve(process.argv[2]):fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(join(root,'test','provider-routes.mjs'));
const compiler=process.env.ESBUILD;
const esbuild=require(compiler?(isAbsolute(compiler)?compiler:resolve(root,compiler)):'esbuild');
const out=await mkdtemp(join(tmpdir(),'ait-glossary-'));
try {
 await esbuild.build({stdin:{contents:'export {useHost} from "./core/host"; export {useNet} from "./core/net"; export {settlingKeys} from "./core/vault"; export {translate,translateBatch,forgetAnswers,collectContext} from "./core/translate";',loader:'ts',resolveDir:root},bundle:true,format:'esm',platform:'neutral',outfile:join(out,'core.mjs')});
 const {useHost,useNet,settlingKeys,translate,translateBatch,forgetAnswers,collectContext}=await import(pathToFileURL(join(out,'core.mjs')).href);
 const settings={provider:'openai',openaiApiKey:'fixture',openaiModel:'test-model',baseUrl:'https://test.invalid/v1',sentLanguage:'Russian',receivedLanguage:'Russian',locale:'en',glossary:'Aster',extraInstructions:'',gender:'unset',formality:'match',useContext:false,fallbackProvider:'none'};
 useHost({config:()=>settings,set:()=>{},recent:()=>[],meId:()=>undefined,notice:()=>{}});
 const seen=[];
 useNet(async req=>{
   const body=JSON.parse(req.body),text=body.messages?.[1]?.content??'';
   seen.push(text);
   const japanese=/^Translate (?:this Discord message|each of these Discord messages) into Japanese\./.test(body.messages?.[0]?.content??'');
   const answer=japanese?'明日また会いましょう。':text.includes('{{1}}')?'{{1}} привет, как дела?':'Астер привет, как дела?';
   const headers=[...text.matchAll(/^=== (\d+).*===$/gm)];
   return {status:200,data:JSON.stringify({choices:[{message:{content:headers.length?headers.map(h=>'=== '+h[1]+' ===\n[en] '+answer).join('\n'):'[en] '+answer},finish_reason:'stop'}]}),header:()=>null};
 });
 const input='Aster hello, how are you?';
 const cases=['sent','received','batch'];
 let failures=0;
 for(const mode of ['remove','add']) for(const kind of cases){
  settings.glossary=mode==='remove'?'Aster':'';forgetAnswers();seen.length=0;
  let resume;settlingKeys(new Promise(r=>resume=r));
  const result={};
  const started=kind==='batch'?translateBatch('chat',[{id:'one',text:input}],(id,data)=>result[id]=data):translate(kind,input);
  settings.glossary=mode==='remove'?'':'Aster';resume();
  try{
   const first=await started;
   const next=await translate(kind==='batch'?'received':kind,input,kind==='batch'?collectContext('chat','one',undefined,{kind:'received',text:input}):'');
   
   const expected=mode==='remove'?'Астер привет, как дела?':'Aster привет, как дела?';
   assert.equal((kind==='batch'?result.one:first).text,expected);
   assert.equal(next.text,expected);
   assert.equal(seen.length,1);
   console.log('PASS',mode,kind);
  }catch(e){failures++;console.log('FAIL',mode,kind,e.message);}
 }
 settings.glossary='Aster';forgetAnswers();seen.length=0;
 let resume;settlingKeys(new Promise(r=>resume=r));
 try{
  const result=await Promise.race([translate('sent','Aster'),new Promise((_,reject)=>setTimeout(()=>reject(new Error('pure kept text needlessly waited for key setup')),100))]);
  assert.equal(result.text,'Aster');assert.equal(seen.length,0);console.log('PASS pure kept without waiting');
 }catch(e){failures++;console.log('FAIL pure kept without waiting',e.message)}finally{resume()}
 for(const kind of ['received','batch']){
  settings.receivedLanguage='Russian';settings.glossary='';forgetAnswers();seen.length=0;
  let resume;settlingKeys(new Promise(r=>resume=r));
  const result={};const input='We will meet again tomorrow.';
  const ctx=collectContext('chat','one',undefined,{kind:'received',text:input});
  const started=kind==='batch'?translateBatch('chat',[{id:'one',text:input}],(id,data)=>result[id]=data):translate('received',input,ctx);
  settings.receivedLanguage='Japanese';resume();
  try{
   const first=await started;
   const next=await translate('received',input,ctx);
   
   assert.equal((kind==='batch'?result.one:first).text,'明日また会いましょう。');
   assert.equal(next.text,'明日また会いましょう。');
   assert.equal(seen.length,1);
   console.log('PASS language changed',kind);
  }catch(e){failures++;console.log('FAIL language changed',kind,e.message);}
 }
 console.log(`${9-failures} passed, ${failures} failed`);
 process.exitCode=failures?1:0;
}finally{await rm(out,{recursive:true,force:true});}
