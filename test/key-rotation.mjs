/*
 * Exact production core, synthetic transport and vault. No credentials or networking.
 * Usage: node test/key-rotation.mjs (candidate by default) or pass a checkout and mode.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root=process.argv[2]?resolve(process.argv[2]):fileURLToPath(new URL('..',import.meta.url)), mode=process.argv[3]??'retry';
const require=createRequire(join(root,'test','bare.mjs'));
const esbuild=require(process.env.ESBUILD?resolve(process.env.ESBUILD):'esbuild');
const out=await mkdtemp(join(tmpdir(),'ait-key-rotation-'));
let pass=0, fail=0;
try {
  await esbuild.build({stdin:{contents:'export {useHost} from "./core/host"; export {useVault,refreshKeys,KEY_CHANGED} from "./core/vault"; export {translate,translateBatch,forgetAnswers,wasCancelled} from "./core/translate";',resolveDir:root,loader:'ts'},bundle:true,format:'esm',platform:'neutral',outfile:join(out,'core.mjs')});
  const core=await import(pathToFileURL(join(out,'core.mjs')).href);
  let serial=0, settings, authoritative, primary, backup, requests, sent, lists, shown, beforeReply, listHook, fault, notices;
  const host=()=>({config:()=>settings,set:(k,v)=>{settings[k]=v},recent:()=>[],meId:()=>undefined,notice:(msg)=>notices.push(msg)});
  const state=()=>({keys:Object.fromEntries(Object.entries(authoritative).map(([r,x])=>[r,{...x}])),protection:'system'});
  const slot=(id)=>({id,provider:'openai',keys:{},models:{openai:'fixture-model'},baseUrls:{openai:'https://'+id+'.invalid/v1'}});
  const info=(id,credential)=>({provider:'openai',baseUrl:'https://'+id+'.invalid/v1',hint:'',credential});
  const setRevision=(ref,rev)=>{authoritative[ref]={...authoritative[ref],credential:rev}};
  const answer=(r)=> {
     const body=r.text.includes('=== 1')?'=== 1 ===\n[en] первый перевод\n=== 2 ===\n[en] второй перевод':r.system.includes('why:')?'Corrected test phrase\nwhy: Исправлена грамматика.':'[en] тестовый перевод';
     return {status:200,data:JSON.stringify({choices:[{message:{content:body},finish_reason:'stop'}],usage:{prompt_tokens:123}})};
  };
  const setup=async(withBackup=false)=>{
     const id=++serial;primary='primary'+id+':openai';backup='backup'+id+':openai';
     requests=[];sent=[];lists=0;shown=[];notices=[];beforeReply=undefined;listHook=undefined;fault=undefined;
     const slots=[slot('primary'+id),...(withBackup?[slot('backup'+id)]:[])];
     settings={providerSlots:JSON.stringify(slots),provider:'openai',openaiModel:'fixture-model',sentLanguage:'Russian',receivedLanguage:'Russian',locale:'en',glossary:'',extraInstructions:'',gender:'unset',formality:'match',useContext:false,fallbackProvider:'none'};
     authoritative=Object.fromEntries(slots.map((s,i)=>[s.id+':openai',info(s.id,i?'backup-a':'old-a')]));
     core.useHost(host());core.forgetAnswers();
     core.useVault({list:async()=>{lists++;await listHook?.();return state()},save:async()=>state(),forget:async()=>state()});
     globalThis.VencordNative={pluginHelpers:{'AI Translate':{makeAiTranslateRequest:async payload=>{
       const r=JSON.parse(payload);requests.push({ref:r.keyRef,revision:r.keyRevision,model:r.model,url:r.baseUrl});
       await beforeReply?.(r);
       const k=authoritative[r.keyRef];
       if(fault)return fault(r);
       if(!k)return {status:-1,data:'no key is saved for this slot',notSent:true};
       if(r.keyRevision!==k.credential)return {status:-1,data:core.KEY_CHANGED,notSent:true};
       sent.push({ref:r.keyRef,revision:r.keyRevision,url:r.baseUrl});
       return answer(r);
     }}}};
     await core.refreshKeys();
  };
  const send=(tag,signal)=>core.translate('received','English test phrase '+tag+' '+serial,'',false,signal);
  const batch=()=>core.translateBatch('fixture-channel',[{id:'one',text:'First English message',author:'Fixture A'},{id:'two',text:'Second English message',author:'Fixture B'}],(id,r)=>shown.push([id,r.text]));
  const check=async(label,fn)=>{try{await fn();pass++;console.log('PASS',label)}catch(e){fail++;console.log('FAIL',label,e.stack??e.message)}};
  const firstKeyChanged=async(p)=>assert.rejects(p,/API key.*changed/i);
  const kinds=()=>sent.map(x=>x.ref===primary?'primary':'backup');
  await check('stable credential sends exactly once',async()=>{await setup();assert.equal((await send('stable')).text,'Тестовый перевод');assert.deepEqual(kinds(),['primary']);assert.equal(lists,1)});
  await check('another tab rotates key: no old revision is sent; next request can use new revision',async()=>{
    await setup();setRevision(primary,'new-b');
    if(mode!=='retry'){await firstKeyChanged(send('first'));assert.deepEqual(sent,[]);assert.equal(requests.length,1)}
    else{assert.equal((await send('first')).text,'Тестовый перевод');assert.deepEqual(sent.map(r=>r.revision),['new-b']);assert.equal(requests.length,2)}
    assert.equal((await send('next')).text,'Тестовый перевод');assert.ok(sent.every(r=>r.revision==='new-b'));
  });
  await check('repeated rotation never loops or sends stale revision',async()=>{
    await setup();setRevision(primary,'new-b');beforeReply=()=>{
      // Fail deterministically on an accidental third call, rather than loop
      // forever on a mutated retry counter.
      if(requests.length>2)throw new Error('fixture: third credential attempt');
      setRevision(primary,'rotated-'+requests.length);
    };
    await firstKeyChanged(send('multiple'));assert.ok(requests.length<=2);assert.equal(sent.length,0);
  });
  await check('ordinary provider failure with KEY_CHANGED text but no notSent never replays same slot',async()=>{
    await setup();fault=()=>({status:-1,data:core.KEY_CHANGED});await firstKeyChanged(send('ambiguous'));
    assert.equal(requests.length,1);assert.equal(lists,1);
  });
  await check('ambiguous KEY_CHANGED after an independent metadata refresh must not replay',async()=>{
    await setup();
    beforeReply=async()=>{setRevision(primary,'new-b');await core.refreshKeys();beforeReply=undefined};
    fault=r=>r.keyRevision==='old-a'?{status:-1,data:core.KEY_CHANGED}:answer(r);
    await firstKeyChanged(send('ambiguous after refresh'));
    assert.equal(requests.length,1);assert.equal(lists,2);
  });
  await check('key removed while refresh in flight never sends under removed key',async()=>{
    await setup();setRevision(primary,'new-b');listHook=()=>{delete authoritative[primary]};
    await assert.rejects(send('removed'));assert.equal(sent.length,0);assert.ok(requests.length<=2);
  });
  await check('saved Other URL changed in another window: old-origin route must not replay',async()=>{
    await setup();setRevision(primary,'new-b');authoritative[primary].baseUrl='https://changed-fixture.invalid/v1';
    await assert.rejects(send('changed-origin'));assert.equal(sent.length,0);assert.ok(requests.length<=2);
    await assert.rejects(send('next-stale-config'));assert.equal(sent.length,0);
  });
  await check('Escape during metadata refresh never dispatches or falls back',async()=>{
    await setup(true);setRevision(primary,'new-b');let finish,entered;const ready=new Promise(r=>entered=r);
    listHook=()=>{entered();return new Promise(r=>finish=r)};
    const ac=new AbortController(),p=send('cancel',ac.signal);
    await ready;ac.abort();finish();await assert.rejects(p,core.wasCancelled);assert.equal(sent.length,0);assert.equal(requests.length,1);
  });
  await check('backup after stale primary never uses old revision; no duplicate actual request',async()=>{
    await setup(true);setRevision(primary,'new-b');assert.equal((await send('fallback')).text,'Тестовый перевод');
    assert.equal(sent.length,1);assert.notEqual(sent[0].revision,'old-a');
    if(mode!=='retry')assert.deepEqual(kinds(),['backup']);
  });
  await check('stale batched messages do not attach partial results, next attempt maps ids exactly once',async()=>{
    await setup();setRevision(primary,'new-b');
    if(mode!=='retry'){await firstKeyChanged(batch());assert.deepEqual(shown,[]);assert.equal(sent.length,0);await batch()}
    else await batch();
    assert.deepEqual(shown,[['one','Первый перевод'],['two','Второй перевод']]);assert.deepEqual(sent.map(r=>r.revision),['new-b']);
  });
  const daily=()=>({status:429,data:JSON.stringify({error:{message:"fixture: requests per day (RPD): Limit 100, Used 100, Requested 1. Please try again in 14m24s.",type:"requests",code:"rate_limit_exceeded"}})});
  const seedBlock=async()=>{fault=daily;await assert.rejects(send('initial daily limit'));fault=undefined;assert.equal(requests.length,1)};
  await check('daily-blocked old account: new revision can use its own quota without opening Providers',async()=>{
    await setup();await seedBlock();setRevision(primary,'new-b');
    if(mode==='baseline'){
      await assert.rejects(send('daily block after rotation'));assert.equal(requests.length,1);
      await core.refreshKeys();
    }
    assert.equal((await send('after rotation')).text,'Тестовый перевод');
    assert.deepEqual(sent.map(x=>x.revision),['new-b']);assert.equal(lists,2);
  });
  await check('unchanged key stays blocked; concurrent and repeated checks coalesce and throttle',async()=>{
    await setup();await seedBlock();
    const results=await Promise.allSettled([send('a'),send('b'),send('c')]);
    assert.ok(results.every(r=>r.status==='rejected'));
    await assert.rejects(send('d'));assert.equal(requests.length,1);
    assert.equal(lists,mode==='baseline'?1:2);
  });
  await check('changed saved Other origin cannot authorize original route',async()=>{
    await setup();await seedBlock();setRevision(primary,'new-b');authoritative[primary].baseUrl='https://changed-fixture.invalid/v1';
    await assert.rejects(send('other origin'));assert.equal(requests.length,1);assert.equal(sent.length,0);
  });
  await check('removed key and missing revision cannot authorize a new request',async()=>{
    await setup();await seedBlock();delete authoritative[primary];
    await assert.rejects(send('removed'));assert.equal(requests.length,1);
    await setup();await seedBlock();delete authoritative[primary].credential;
    await assert.rejects(send('no revision'));assert.equal(requests.length,1);
  });
  await check('failed metadata refresh does not release blocked quota',async()=>{
    await setup();await seedBlock();setRevision(primary,'new-b');listHook=()=>{throw Error('fixture failure')};
    await assert.rejects(send('failed'));assert.equal(requests.length,1);
  });
  await check('replacing key then returning to old revision keeps old day block',async()=>{
    await setup();await seedBlock();setRevision(primary,'new-b');
    if(mode==='baseline')await core.refreshKeys();
    await send('new');assert.equal(requests.length,2);
    setRevision(primary,'old-a');await core.refreshKeys();
    await assert.rejects(send('back to old'));assert.equal(requests.length,2);
  });
  await check('new revision with existing day block remains blocked',async()=>{
    await setup();await seedBlock();setRevision(primary,'new-b');await core.refreshKeys();
    fault=daily;await assert.rejects(send('new also blocked'));fault=undefined;
    setRevision(primary,'old-a');await core.refreshKeys();setRevision(primary,'new-b');
    await assert.rejects(send('new still blocked'));assert.equal(requests.length,2);
  });
  if(mode!=='baseline') {
    await check('cancel during blocked metadata refresh stops without fallback',async()=>{
      await setup();await seedBlock();setRevision(primary,'new-b');
      let finish,entered;const ready=new Promise(r=>entered=r);listHook=()=>{entered();return new Promise(r=>finish=r)};
      const ac=new AbortController(),p=send('cancel while blocked',ac.signal);p.catch(()=>{});
      assert.equal(await Promise.race([ready.then(()=>true),new Promise(r=>setTimeout(()=>r(false),100))]),true);ac.abort();finish();
      await assert.rejects(p,core.wasCancelled);assert.equal(requests.length,1);
    });
    await check('config route changed during metadata read cannot rebind old route',async()=>{
      await setup();await seedBlock();setRevision(primary,'new-b');
      listHook=()=>{let slots=JSON.parse(settings.providerSlots);slots[0].models.openai='different-model';settings.providerSlots=JSON.stringify(slots)};
      await assert.rejects(send('changed model'));assert.equal(requests.length,1);
    });
  }
  if(mode!=='baseline') {
    await check('daily-blocked backup rotates: same fallback policy, new backup revision once',async()=>{
      await setup(true);
      fault=r=>r.keyRef===primary?{status:503,data:'fixture upstream unavailable'}:daily();
      await assert.rejects(send('backup daily blocked'));assert.equal(requests.length,2);
      setRevision(backup,'backup-b');fault=undefined;
      // Primary still refuses; actual request to backup must have fresh revision.
      beforeReply=()=>{};
      fault=r=>{
        if(r.keyRef===primary)return {status:503,data:'fixture upstream unavailable'};
        assert.equal(r.keyRevision,'backup-b');sent.push({ref:r.keyRef,revision:r.keyRevision,url:r.baseUrl});return answer(r);
      };
      await send('rotated backup');assert.deepEqual(kinds(),['backup']);assert.equal(requests.length,4);
    });
    await check('a second refresh after cooldown learns the rotated key without resetting the old quota',async()=>{
      await setup();await seedBlock();
      await assert.rejects(send('no change'));
      setRevision(primary,'new-b');await assert.rejects(send('inside cooldown'));
      assert.equal(requests.length,1);assert.equal(lists,2);
      const oldNow=Date.now;const time=oldNow();Date.now=()=>time+1100;
      try{await send('after cooldown');assert.equal(requests.length,2);assert.equal(lists,3)}finally{Date.now=oldNow}
    });
  }
  await check('a failed vault refresh stops safely and a later successful refresh permits next request',async()=>{
    await setup();setRevision(primary,'new-b');listHook=()=>{throw new Error('fixture list failure')};
    await assert.rejects(send('failed refresh'));assert.equal(sent.length,0);assert.ok(requests.length<=2);
    listHook=undefined;await core.refreshKeys();assert.equal((await send('after refresh')).text,'Тестовый перевод');assert.deepEqual(sent.map(x=>x.revision),['new-b']);
  });
  if(mode==='retry') {
    await check('one rotation retry per whole operation, even after primary fails and backup changed', async()=>{
      await setup(true);
      setRevision(primary,'new-b');setRevision(backup,'backup-b');
      fault=r=>{
        const k=authoritative[r.keyRef];
        if(r.keyRevision!==k.credential)return {status:-1,data:core.KEY_CHANGED,notSent:true};
        sent.push({ref:r.keyRef,revision:r.keyRevision,url:r.baseUrl});
        if(r.keyRef===primary)return {status:503,data:'fixture upstream unavailable'};
        return answer(r);
      };
      await assert.rejects(send('two concurrent rotations'));
      assert.deepEqual(requests.map(x=>[x.ref,x.revision]),[[primary,'old-a'],[primary,'new-b'],[backup,'backup-a']]);
      assert.deepEqual(sent.map(x=>[x.ref,x.revision]),[[primary,'new-b']]);
      assert.equal((await send('next operation')).text,'Тестовый перевод');
      assert.equal(sent.at(-1).revision,'backup-b');
    });
    await check('no revision change after confirmed notSent cannot trigger retry',async()=>{
      await setup();fault=()=>({status:-1,data:core.KEY_CHANGED,notSent:true});
      await firstKeyChanged(send('unchanged holder'));assert.equal(requests.length,1);assert.equal(sent.length,0);
    });
    await check('rotated key already blocked for the day is not dispatched',async()=>{
      await setup();setRevision(primary,'new-b');await core.refreshKeys();await seedBlock();
      setRevision(primary,'old-a');await core.refreshKeys();setRevision(primary,'new-b');
      await assert.rejects(send('blocked new key'));assert.equal(requests.length,2);
      assert.equal(sent.length,0);
    });
    await check('confirmed notSent while model changes never replays earlier model',async()=>{
      await setup();setRevision(primary,'new-b');listHook=()=>{const slots=JSON.parse(settings.providerSlots);slots[0].models.openai='changed';settings.providerSlots=JSON.stringify(slots)};
      await assert.rejects(send('changed model'));assert.equal(requests.length,1);assert.equal(sent.length,0);
    });
    await check('confirmed notSent while provider order changes never replays old slot rank',async()=>{
      await setup(true);setRevision(primary,'new-b');
      listHook=()=>{settings.providerSlots=JSON.stringify(JSON.parse(settings.providerSlots).reverse())};
      await send('reorder');assert.deepEqual(kinds(),['backup']);assert.equal(requests.length,2);
    });
    await check('successful retry counted under new revision; new daily refusal blocks further sends',async()=>{
      await setup();setRevision(primary,'new-b');
      beforeReply=r=>{if(r.keyRevision==='new-b')fault=daily};
      await assert.rejects(send('new refuses'));assert.equal(requests.length,2);
      fault=undefined;beforeReply=undefined;await assert.rejects(send('still blocked'));assert.equal(requests.length,2);
    });
  }
  console.log(`${pass} passed; ${fail} failed; mode=${mode}`);process.exitCode=fail?1:0;
}finally{delete globalThis.VencordNative;await rm(out,{recursive:true,force:true})}
