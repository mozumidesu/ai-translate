/* A stale vault listing must report missing API key, not a network error.
 * Run on the real shared core; all keys and network replies are synthetic.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, isAbsolute } from "node:path";
import { createRequire } from "node:module";
const root=new URL("../",import.meta.url).pathname;
const require=createRequire(import.meta.url);
const compiler=process.env.ESBUILD;
const esbuild=require(compiler?(isAbsolute(compiler)?compiler:resolve(root,compiler)):"esbuild");
const out=await mkdtemp(join(tmpdir(),"ait-missing-key-"));
let passed=0,failed=0;
try {
  await esbuild.build({stdin:{contents:`export { useHost } from "./core/host"; export { useNet } from "./core/net"; export { translate,forgetAnswers } from "./core/translate"; export { useVault, refreshKeys, credentialTag } from "./core/vault"; export { t } from "./core/locales";`,resolveDir:root,loader:"ts"},bundle:true,format:"esm",platform:"neutral",outfile:join(out,"bundle.mjs")});
  const m=await import(join(out,"bundle.mjs"));
  const URL="https://fixture.invalid/v1", KEY="fixture-only-key-1234", REF="one:openai";
  const config={providerSlots: JSON.stringify([{id:"one",provider:"openai",keys:{},models:{openai:"fixture"},baseUrls:{openai:URL}}]),receivedLanguage:"Russian",sentLanguage:"Russian",glossary:"",extraInstructions:"",gender:"unset",formality:"match",locale:"en",useContext:false,fallbackProvider:"none"};
  m.useHost({config:()=>config,set:()=>{},recent:()=>[],meId:()=>undefined,notice:()=>{}});
  let calls=0,seq=0,mode="missing";
  const metadata={keys:{[REF]:{provider:"openai",baseUrl:URL,hint:"1234",credential:await m.credentialTag(KEY,REF)}},protection:"browser"};
  const vault={list:async()=>metadata,save:async()=>metadata,forget:async()=>metadata,reveal:async()=>mode==="missing"?undefined:{provider:"openai",baseUrl:mode==="route"?"https://changed.invalid/v1":URL,key:KEY}};
  m.useVault(vault);
  await m.refreshKeys();
  m.useNet(async()=>{calls++;return {status:-1,data:mode==="spoof"?"no key is saved for this slot":"fixture disconnected",header:()=>null};});
  const check=async(label,fn)=>{try{await fn();passed++;console.log("PASS",label);}catch(e){failed++;console.log("FAIL",label,e.message);}};
  const send=()=>m.translate("received","Synthetic fixture sentence "+(++seq),"",false);
  const errorOf=async()=>{try{await send();assert.fail("expected failure");}catch(e){return String(e.message);}};
  for(const locale of ["en","ru","uk","ro","de","es","fr","pt","ja","zh","th","vi","tr","id","ar","ko"]){
    config.locale=locale;mode="missing";calls=0;m.forgetAnswers();
    await check(locale+" missing saved key is localized, provider not contacted",async()=>{
      const error=await errorOf();
      const template=m.t("error.noKey",{provider:"__provider__"});
      const start=template.split("__provider__")[0],end=template.split("__provider__")[1];
      assert.equal(calls,0);assert.ok(error.includes(start)&&error.includes(end),error);
    });
  }
  config.locale="en";mode="route";calls=0;m.forgetAnswers();
  await check("changed route still refuses without network",async()=>{assert.match(await errorOf(),/No API key set/);assert.equal(calls,0);});
  mode="network";calls=0;m.forgetAnswers();
  await check("actual network fault stays network error",async()=>{assert.match(await errorOf(),/Network error.*fixture disconnected/);assert.ok(calls>0);});
  mode="spoof";calls=0;m.forgetAnswers();
  await check("transport error with same literal is not a missing-key refusal",async()=>{assert.match(await errorOf(),/Network error.*no key is saved for this slot/);assert.ok(calls>0);});
}finally{await rm(out,{recursive:true,force:true});}
console.log(passed+" passed, "+failed+" failed");
process.exitCode=failed?1:0;
