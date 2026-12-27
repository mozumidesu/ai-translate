/* AI Translate — do not re-query known daily-blocked backups; learn token costs only from token limits. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve,join,isAbsolute } from 'node:path';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath,pathToFileURL } from 'node:url';
const native=process.argv.includes('--native');
const given=process.argv.slice(2).find(a=>a!=='--native');
const root=given?resolve(given):fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(join(root,'test','provider-routes.mjs'));
const compiler=process.env.ESBUILD;
const esbuild=require(compiler ? (isAbsolute(compiler) ? compiler : resolve(root,compiler)) : 'esbuild');
const out=await mkdtemp(join(tmpdir(),'ait-backup-'));
await esbuild.build({stdin:{contents:'export {useHost} from "./core/host"; export {useNet} from "./core/net"; export {translate,translateBatch,forgetAnswers} from "./core/translate";',loader:'ts',resolveDir:root},bundle:true,format:'esm',platform:'neutral',outfile:join(out,'core.mjs')});
const {useHost,useNet,translate,translateBatch,forgetAnswers}=await import(pathToFileURL(join(out,'core.mjs')).href);
const slot=(id,model='fixture-model',base=id)=>({id,provider:'openai',keys:{openai:'fixture-only'},models:{openai:model},baseUrls:{openai:`https://${base}.invalid/v1`}});
const settings={providerSlots:'',provider:'openai',openaiApiKey:'fixture-only',openaiModel:'fixture-model',sentLanguage:'Russian',receivedLanguage:'Russian',locale:'en',glossary:'',extraInstructions:'',gender:'unset',formality:'match',useContext:false,fallbackProvider:'none'};
useHost({config:()=>settings,set:()=>{},recent:()=>[],meId:()=>undefined,notice:()=>{}});
let calls=[],rules={},name=0,passed=0,failed=0;
const keyA="fixture-account-A-same",keyB="fixture-account-B-same";
function changeKey(index,key){const slots=JSON.parse(settings.providerSlots);slots[index].keys.openai=key;settings.providerSlots=JSON.stringify(slots);}
const originalNow=Date.now;let time=originalNow();Date.now=()=>time;
const rows=()=>calls.splice(0).map(c=>c.host);
const daily=(wait='14m24s',type='requests',extra={})=>({status:429,data:JSON.stringify({error:{message:`fixture: ${type} per day (${type==='tokens'?'TPD':'RPD'}): Limit 100, Used 100, Requested ${type==='tokens'?3456:1}. Please try again in ${wait}.`,type,code:'rate_limit_exceeded'}}),...extra});
const denied=()=>({status:401,data:'{"error":{"message":"Invalid API key"}}'});
const success=()=>({status:200,data:JSON.stringify({choices:[{message:{content:'[en] тестовый перевод'},finish_reason:'stop'}]})});
const run=(url,data)=>{const host=new URL(url).hostname.split('.')[0];const record={host,model:data.model};calls.push(record);return (rules[host]??success)(record);};
if(native){globalThis.VencordNative={pluginHelpers:{'AI Translate':{makeAiTranslateRequest:async payload=>{const p=JSON.parse(payload);return run(p.baseUrl,p)}}}};}else useNet(async req=>{const res=await run(req.url,JSON.parse(req.body));const headers=res.budget?{'x-ratelimit-limit-tokens':String(res.budget.limit),'x-ratelimit-remaining-tokens':String(res.budget.remaining),'x-ratelimit-reset-tokens':`${res.budget.refillMs}ms`}:{};return {...res,header:key=>headers[key.toLowerCase()]??null};});
function setup(n=3){forgetAnswers();calls=[];rules={};name++;const slots=Array.from({length:n},(_,i)=>slot(`case${name}-${i}`));settings.providerSlots=JSON.stringify(slots);return slots.map(s=>s.id);}
const msg=(tag,kind='sent')=>translate(kind,`synthetic message ${name} ${tag}`);
const blocked=async(tag,kind)=>assert.rejects(msg(tag,kind),/daily limit/);
async function check(label,f){try{await f();passed++;console.log('PASS',label)}catch(e){failed++;console.log('FAIL',label,e.message)}}
try{
 await check('all three daily-blocked: later sent, received, correct and batch ask zero',async()=>{const ids=setup();for(const id of ids)rules[id]=()=>daily();await blocked('first');assert.deepEqual(rows(),ids);for(const kind of ['sent','received','correct']){await blocked('later '+kind,kind);assert.deepEqual(rows(),[]);}await assert.rejects(translateBatch('fixture',[{id:'m1',text:'one example message'},{id:'m2',text:'another example message'}],()=>assert.fail('unexpected translation')),/daily limit/);assert.deepEqual(rows(),[]);});
 await check('primary rejected, first backup known blocked, healthy last backup used',async()=>{const [a,b,c]=setup();rules[a]=denied;rules[b]=()=>daily();await msg('first');assert.deepEqual(rows(),[a,b,c]);await msg('second');assert.deepEqual(rows(),[a,c]);});
 await check('recovered backup becomes eligible when its reported wait expires',async()=>{const [a,b,c]=setup();rules[a]=denied;rules[b]=()=>daily('1s');await msg('first');assert.deepEqual(rows(),[a,b,c]);await msg('second');assert.deepEqual(rows(),[a,c]);time+=1001;rules[b]=success;await msg('after expiry');assert.deepEqual(rows(),[a,b]);});
 await check('backup different model has no unrelated daily block',async()=>{const [a,b,c]=setup();rules[a]=denied;rules[b]=()=>daily();await msg('first');assert.deepEqual(rows(),[a,b,c]);const slots=JSON.parse(settings.providerSlots);slots[1].models.openai='new-model';settings.providerSlots=JSON.stringify(slots);rules[b]=success;await msg('new model');assert.deepEqual(rows(),[a,b]);});
 await check('backup different endpoint has no unrelated daily block',async()=>{const [a,b,c]=setup();rules[a]=denied;rules[b]=()=>daily();await msg('first');assert.deepEqual(rows(),[a,b,c]);const slots=JSON.parse(settings.providerSlots);const other=b+'-new';slots[1].baseUrls.openai=`https://${other}.invalid/v1`;settings.providerSlots=JSON.stringify(slots);await msg('new endpoint');assert.deepEqual(rows(),[a,other]);});
 await check('healthy backup is used while primary day block still active',async()=>{const [a,b,c]=setup();rules[a]=()=>daily();rules[b]=()=>daily();await msg('first');assert.deepEqual(rows(),[a,b,c]);await msg('next');assert.deepEqual(rows(),[c]);});
 await check('RPD count Requested 1 must not poison per-character token estimate',async()=>{const [a,b]=setup(2);rules[a]=()=>daily('1s','requests',{budget:{limit:8000,remaining:2,refillMs:60000}});await msg('first');assert.deepEqual(rows(),[a,b]);time+=1001;rules[a]=success;await msg('next');assert.deepEqual(rows(),[b]);});
 await check('TPD Requested 3456 still teaches token budget after day block expires',async()=>{const [a,b]=setup(2);rules[a]=()=>daily('1s','tokens',{budget:{limit:8000,remaining:3100,refillMs:60000}});await msg('first');assert.deepEqual(rows(),[a,b]);time+=1001;rules[a]=success;await msg('next');assert.deepEqual(rows(),[b]);});
 await check('a per-minute 429 backup is not marked as daily-blocked',async()=>{const [a,b,c]=setup();rules[a]=denied;rules[b]=()=>({status:429,data:JSON.stringify({error:{message:'fixture: requests per minute (RPM), Requested 1. Please retry in 30s.',type:'requests'}})});await msg('first');assert.deepEqual(rows(),[a,b,c]);rules[b]=success;await msg('second');assert.deepEqual(rows(),[a,b]);});

 await check('changed primary key gets its own chance; equal hint is immaterial',async()=>{const [a,b]=setup(2);changeKey(0,keyA);rules[a]=()=>daily();await msg('old quota');assert.deepEqual(rows(),[a,b]);changeKey(0,keyB);rules[a]=success;await msg('new actual key');assert.deepEqual(rows(),[a]);});
 await check('changed backup key gets its own chance',async()=>{const [a,b,c]=setup();changeKey(1,keyA);rules[a]=denied;rules[b]=()=>daily();await msg('old quota');assert.deepEqual(rows(),[a,b,c]);changeKey(1,keyB);rules[b]=success;await msg('new actual key');assert.deepEqual(rows(),[a,b]);});
 await check('a late daily refusal from old key cannot poison the replacement',async()=>{const [a,b]=setup(2);changeKey(0,keyA);let resolveOld,started;const began=new Promise(r=>started=r);rules[a]=()=>{started();return new Promise(r=>resolveOld=r)};const old=msg('old pending');await began;assert.deepEqual(rows(),[a]);changeKey(0,keyB);rules[a]=success;await msg('new before old refusal');assert.deepEqual(rows(),[a]);resolveOld(daily());await old;assert.deepEqual(rows(),[b]);await msg('new after old refusal');assert.deepEqual(rows(),[a]);});
 await check('resaving same key does not reset a real quota',async()=>{const [a,b]=setup(2);changeKey(0,keyA);rules[a]=()=>daily();await msg('old quota');assert.deepEqual(rows(),[a,b]);changeKey(0,' '+keyA+' ');await msg('same key');assert.deepEqual(rows(),[b]);});
 await check('new key rejected by provider still becomes day-blocked',async()=>{const [a,b]=setup(2);changeKey(0,keyA);rules[a]=()=>daily();await msg('old quota');assert.deepEqual(rows(),[a,b]);changeKey(0,keyB);await msg('different key rejected');assert.deepEqual(rows(),[a,b]);await msg('same new key still blocked');assert.deepEqual(rows(),[b]);});
 await check('returning to a previously blocked key preserves its quota',async()=>{const [a,b]=setup(2);changeKey(0,keyA);rules[a]=()=>daily();await msg('old quota');assert.deepEqual(rows(),[a,b]);changeKey(0,keyB);rules[a]=success;await msg('different actual key');assert.deepEqual(rows(),[a]);changeKey(0,keyA);await msg('return to old actual key');assert.deepEqual(rows(),[b]);});
 console.log(`${passed} passed, ${failed} failed (${native?'native bridge':'web'})`);process.exitCode=failed?1:0;
}finally{Date.now=originalNow;await rm(out,{recursive:true,force:true})}
