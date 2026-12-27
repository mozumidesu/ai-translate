import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { isAbsolute,join,resolve } from 'node:path';
import { pathToFileURL,fileURLToPath } from 'node:url';
const root=process.argv[2]?resolve(process.argv[2]):fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(join(root,'test','bare.mjs'));const compiler=process.env.ESBUILD;const esbuild=require(compiler?(isAbsolute(compiler)?compiler:resolve(root,compiler)):'esbuild');const out=await mkdtemp(join(tmpdir(),'ait-refund-'));
let pass=0,fail=0;
try{
 await esbuild.build({stdin:{contents:'export {useNet} from "./core/net"; export {useHost} from "./core/host"; export {useVault,refreshKeys,credentialTag} from "./core/vault"; export {entries,clear} from "./core/log"; export {translate,wasCancelled,forgetAnswers} from "./core/translate";',resolveDir:root,loader:'ts'},bundle:true,format:'esm',platform:'neutral',outfile:join(out,'core.mjs')});
 const core=await import(pathToFileURL(join(out,'core.mjs')).href);
 const settings={providerSlots:'',provider:'openai',openaiApiKey:'fixture',openaiModel:'fixture',baseUrl:'https://fixture.invalid/v1',sentLanguage:'Russian',receivedLanguage:'Russian',locale:'en',glossary:'',extraInstructions:'',gender:'unset',formality:'match',useContext:false,fallbackProvider:'none'};
 core.useHost({config:()=>settings,set:()=>{},recent:()=>[],meId:()=>undefined,notice:()=>{}});
 const originalNow=Date.now;const frozenNow=Date.now();Date.now=()=>frozenNow;
 let calls=[], pending=[], deferred=false, networkAbort, networkFail=false, seq=0, keys={}, remaining=5000;
 const setup=async()=>{seq++;remaining=5000;calls=[];pending=[];deferred=false;networkAbort=undefined;networkFail=false;core.forgetAnswers();core.clear();const slots=['first','second'].map(x=>({id:x+seq,provider:'openai',keys:{},models:{openai:'fixture'},baseUrls:{openai:`https://${x}${seq}.invalid/v1`}}));settings.providerSlots=JSON.stringify(slots);keys=Object.fromEntries(slots.map(s=>[s.id+':openai',{provider:'openai',baseUrl:s.baseUrls.openai,hint:''}]));core.useVault({list:async()=>({keys,protection:'browser'}),save:async()=>({keys,protection:'browser'}),forget:async()=>({keys,protection:'browser'}),reveal:async ref=>{const key={...keys[ref],key:'fake-only'};if(deferred){return new Promise(r=>pending.push((missing=false,replacement=key)=>r(missing?undefined:replacement)))}return key;}});await core.refreshKeys();};
 const headers=name=>({'x-ratelimit-limit-tokens':'8000','x-ratelimit-remaining-tokens':String(remaining),'x-ratelimit-reset-tokens':'60s'}[name]??null);
 core.useNet(async req=>{const host=new URL(req.url).hostname;calls.push(host);if(networkAbort){networkAbort.abort();return {status:-1,data:'synthetic network fault after request',header:()=>null};}if(networkFail&&host.startsWith('first'))return {status:-1,data:'synthetic ambiguous network fault',header:()=>null};return {status:200,data:JSON.stringify({choices:[{message:{content:'[en] тестовый перевод'},finish_reason:'stop'}],usage:{prompt_tokens:2500}}),header:headers};});
 const send=(tag,signal)=>core.translate('sent',`synthetic test sentence ${tag} ${seq}`,'',false,signal);
 const names=()=>calls.splice(0).map(c=>c.replace(/\d+\.invalid$/,''));
 const check=async(label,fn)=>{try {await fn();pass++;console.log('PASS',label)}catch(e){fail++;console.log('FAIL',label,e.message)}};
 try {
 await check('cancel while vault reveal is deferred: no request, no error, reservation returned',async()=>{await setup();await send('seed');assert.deepEqual(names(),['first']);deferred=true;const stop=new AbortController();const task=send('cancelled',stop.signal);for(let n=0;!pending.length&&n<100;n++)await new Promise(r=>setTimeout(r,5));assert.equal(pending.length,1);stop.abort();pending.shift()();deferred=false;await assert.rejects(task,core.wasCancelled);assert.deepEqual(names(),[]);const err=core.entries().filter(x=>x.level==='error');const next=await send('next');assert.equal(next.text,'тестовый перевод');assert.deepEqual(names(),['first']);assert.equal(err.length,0);});
 await check('cancel while vault reveal returns no key: no request, no error, reservation returned',async()=>{await setup();await send('seed');assert.deepEqual(names(),['first']);deferred=true;const stop=new AbortController();const task=send('missing',stop.signal);for(let n=0;!pending.length&&n<100;n++)await new Promise(r=>setTimeout(r,5));assert.equal(pending.length,1);stop.abort();pending.shift()(true);deferred=false;await assert.rejects(task,core.wasCancelled);assert.deepEqual(names(),[]);const err=core.entries().filter(x=>x.level==='error');await send('next');assert.deepEqual(names(),['first']);assert.equal(err.length,0);});
 await check('missing key without cancellation still uses a healthy backup',async()=>{await setup();await send('seed');assert.deepEqual(names(),['first']);deferred=true;const task=send('missing without cancellation');for(let n=0;!pending.length&&n<100;n++)await new Promise(r=>setTimeout(r,5));assert.equal(pending.length,1);deferred=false;pending.shift()(true);const answer=await task;assert.equal(answer.text,'тестовый перевод');assert.deepEqual(names(),['second']); await send('key present again');assert.deepEqual(names(),['first']);});
 await check('cancel after transport was called: unknown usage must not be optimistically refunded',async()=>{await setup();await send('seed');assert.deepEqual(names(),['first']);const stop=new AbortController();networkAbort=stop;await assert.rejects(send('cancelled',stop.signal),core.wasCancelled);assert.deepEqual(names(),['first']);networkAbort=undefined;await send('next');assert.deepEqual(names(),['second']);});
 await check('newer provider budget observation is not double-refunded after delayed vault cancellation',async()=>{await setup();remaining=7500;await send('seed');assert.deepEqual(names(),['first']);deferred=true;const stop=new AbortController();const task=send('cancelled',stop.signal);for(let n=0;!pending.length&&n<100;n++)await new Promise(r=>setTimeout(r,5));assert.equal(pending.length,1);deferred=false;remaining=100;await send('concurrent');assert.deepEqual(names(),['first']);stop.abort();pending.shift()();await assert.rejects(task,core.wasCancelled);assert.deepEqual(names(),[]);await send('next');assert.deepEqual(names(),['second']);});
 await check('ordinary missing key cannot refund over a newer budget observation',async()=>{await setup();remaining=7500;await send('seed');assert.deepEqual(names(),['first']);deferred=true;const task=send('missing without cancellation concurrent');for(let n=0;!pending.length&&n<100;n++)await new Promise(r=>setTimeout(r,5));assert.equal(pending.length,1);deferred=false;remaining=100;await send('concurrent');assert.deepEqual(names(),['first']);remaining=7500;pending.shift()(true);await task;assert.deepEqual(names(),['second'],'missing-key fallback');await send('next');assert.deepEqual(names(),['second'],'next route after new observation');});
 await check('rotated saved credential never dispatches under old quota and returns the old reserve',async()=>{
   await setup();const ref=Object.keys(keys)[0], old='fake-only', replacement='fake-replacement';
   const oldRevision=await core.credentialTag(old,ref);assert.ok(oldRevision);
   keys[ref]={...keys[ref],credential:oldRevision};await core.refreshKeys();await send('seed');assert.deepEqual(names(),['first']);
   deferred=true;const task=send('rotate while reveal is waiting');for(let n=0;!pending.length&&n<100;n++)await new Promise(r=>setTimeout(r,5));assert.equal(pending.length,1);
   keys[ref]={...keys[ref],credential:await core.credentialTag(replacement,ref)};await core.refreshKeys();deferred=false;
   pending.shift()(false,{...keys[ref],key:replacement});const answer=await task;assert.equal(answer.text,'тестовый перевод');
   assert.deepEqual(names(),['second'],'stale revision must not dispatch the replacement in the old request');
   keys[ref]={...keys[ref],credential:oldRevision};await core.refreshKeys();
   await send('return to original');assert.deepEqual(names(),['first'],'old reservation was never sent and must be returned to old credential');
 });
 await check('Escape during key rotation never sends either provider and returns the old reserve',async()=>{
   await setup();const ref=Object.keys(keys)[0], old='fake-only', replacement='fake-replacement';
   const oldRevision=await core.credentialTag(old,ref);keys[ref]={...keys[ref],credential:oldRevision};await core.refreshKeys();await send('seed');assert.deepEqual(names(),['first']);
   deferred=true;const stop=new AbortController();const task=send('cancel while rotate',stop.signal);for(let n=0;!pending.length&&n<100;n++)await new Promise(r=>setTimeout(r,5));assert.equal(pending.length,1);
   keys[ref]={...keys[ref],credential:await core.credentialTag(replacement,ref)};await core.refreshKeys();stop.abort();deferred=false;
   pending.shift()(false,{...keys[ref],key:replacement});await assert.rejects(task,core.wasCancelled);assert.deepEqual(names(),[]);
   assert.equal(core.entries().filter(x=>x.level==='error').length,0);
   keys[ref]={...keys[ref],credential:oldRevision};await core.refreshKeys();await send('return after escape');assert.deepEqual(names(),['first']);
 });
 await check('one slot with rotated key gets precise retry notice with no provider call',async()=>{
   await setup();const ref=Object.keys(keys)[0], old='fake-only', replacement='fake-replacement';
   settings.providerSlots=JSON.stringify(JSON.parse(settings.providerSlots).slice(0,1));
   keys[ref]={...keys[ref],credential:await core.credentialTag(old,ref)};await core.refreshKeys();
   deferred=true;const task=send('rotate without backup');for(let n=0;!pending.length&&n<100;n++)await new Promise(r=>setTimeout(r,5));assert.equal(pending.length,1);
   keys[ref]={...keys[ref],credential:await core.credentialTag(replacement,ref)};await core.refreshKeys();deferred=false;
   pending.shift()(false,{...keys[ref],key:replacement});await assert.rejects(task,/API key for .+ changed while the translation was waiting. Try again/);assert.deepEqual(names(),[]);
 });
 await check('ordinary ambiguous network failure is not optimistically refunded',async()=>{await setup();await send('seed');assert.deepEqual(names(),['first']);networkFail=true;await send('network ambiguity');assert.deepEqual(names(),['first','first','first','second']);networkFail=false;await send('next');assert.deepEqual(names(),['second']);});
 }finally{Date.now=originalNow;}
 console.log(`${pass} passed, ${fail} failed`);process.exitCode=fail?1:0;
}finally{await rm(out,{recursive:true,force:true})}
