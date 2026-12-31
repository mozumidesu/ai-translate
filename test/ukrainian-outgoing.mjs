/* Real Discord AI Learn manual and automatic entrypoints, core, parser and history.
 * Synthetic host/provider only; no Discord session or external HTTP. */
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=process.argv[2]?resolve(process.argv[2]):fileURLToPath(new URL('../',import.meta.url));
const esbuild=createRequire(root+'/test/prompts.mjs')('esbuild');const src=readFileSync(root+'/index.tsx','utf8');const dir=mkdtempSync(join(tmpdir(),'learn-language-'));
let conf,window=[],calls=[],replies=[],notices=[];const MessageStore={getMessages:()=>({toArray:()=>window.slice()}),getMessage:(_c,id)=>window.find(m=>m.id===id)};
const UserStore={getCurrentUser:()=>({id:'mine'})},Settings={plugins:{}};globalThis.__learnFixture={Settings,MessageStore,UserStore,ChannelStore:{getChannel:()=>({type:1})},showToast:x=>notices.push(x)};
try {
 await esbuild.build({stdin:{contents:'import "./vencord-host"; export * from "./core/learn"; export {translate,collectContext,isNotWorthTranslating,isJustAName,scriptShare,explanationIdentity,translationIdentity,forgetAnswers,wasCancelled} from "./core/translate"; export {keepPieces} from "./core/keep"; export {useNet} from "./core/net"; export {t} from "./core/locales";',resolveDir:root,loader:'ts'},bundle:true,format:'esm',platform:'node',outfile:join(dir,'core.mjs'),plugins:[{name:'mock-vencord',setup(b){b.onResolve({filter:/^@api\/Settings$/},()=>({path:'settings',namespace:'mock'}));b.onResolve({filter:/^@webpack\/common$/},()=>({path:'common',namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},a=>({loader:'js',contents:a.path==='settings'?'export const Settings=globalThis.__learnFixture.Settings;':'export const {MessageStore,UserStore,ChannelStore,showToast}=globalThis.__learnFixture;'}));}}]});
 const core=await import(pathToFileURL(join(dir,'core.mjs')).href);
 core.useNet(async req=>{assert.match(req.url,/^https:\/\/fixture\.invalid\//);calls.push(JSON.parse(req.body));const response=replies.shift();assert.notEqual(response,undefined,'unexpected provider call');return typeof response==='string'?{status:200,data:JSON.stringify({choices:[{message:{content:response},finish_reason:'stop'}]}),header:()=>null}:response;});
 function slice(a,b){const i=src.indexOf(a),j=src.indexOf(b,i);assert(i>=0&&j>i);return src.slice(i,j)}
 const body=esbuild.transformSync(slice('interface Shown','function languageName(')+slice('function getMessageContent(','// --- plugin ---'),{loader:'tsx',jsxFactory:'h',jsxFragment:'Fragment'}).code;
 const sourceText='Thank you so much and very much 🥺',good='Thank you so much 🥺',wrong='«and very much» is redundant after «so much», so it should be omitted.',ru='«and very much» здесь избыточно после «so much», поэтому эти слова лучше опустить.';
 const make=(id,content,author='mine',at=Date.now()-50)=>({id,channel_id:'fixture-channel',content,timestamp:at,author:{id:author,username:author}});
 const source=make('own',sourceText),prior=make('prior','we can help tomorrow','other',Date.now()-1000);
 const reset=(reads='Russian',sent='English')=>{calls=[];replies=[];notices=[];window=[prior,source];conf={provider:'openai',openaiApiKey:'fixture-only',openaiModel:'qa-model',baseUrl:'https://fixture.invalid/v1',providerSlots:'',fallbackProvider:'none',sentLanguage:sent,receivedLanguage:reads,locale:'en',useContext:true,glossary:'FixtureGlossary',extraInstructions:'',gender:'unset',formality:'match',learnHistory:'',aiLearn:true,onError:'hold',showOriginal:true,explain:true};Settings.plugins['AI Translate']=conf;core.forgetAnswers();};
 const h=(type,props,...children)=>({type,props,children});const flatten=tree=>tree==null||tree===false?'':Array.isArray(tree)?tree.map(flatten).join(' '):typeof tree==='object'?flatten(tree.children):String(tree);
 function harness(){const stubs={h,Fragment:Symbol(),Menu:{MenuItem:'menuitem'},findGroupChildrenByChildId:(_id,x)=>x,belowToTranslate:()=>[],useState:x=>[typeof x==='function'?x():x,()=>{}],useEffect:()=>{},UserStore,settings:{use:()=>conf,store:conf},Parser:{parse:x=>x},cl:x=>x,t:x=>x,TranslateIcon:'T',CorrectIcon:'C',ExplainIcon:'E',MessageStore,literalBackslashes:x=>x,languageName:x=>x,collectContext:core.collectContext,translate:core.translate,splitCorrection:core.splitCorrection,sameMessage:core.sameMessage,changedWords:core.changedWords,keepCorrection:core.keepCorrection,notify:e=>notices.push(String(e)),isChannelEnabled:()=>true,isNotWorthTranslating:core.isNotWorthTranslating,keepPieces:core.keepPieces,isJustAName:core.isJustAName,looksLikeOwnAttempt:core.looksLikeOwnAttempt,scriptShare:core.scriptShare,explanationIdentity:core.explanationIdentity,translationIdentity:core.translationIdentity,document:{addEventListener(){},removeEventListener(){}},MessageActions:{sendMessage(){}},watchSends:()=>false,unwatchSends:()=>{},expectSend:()=>{},originalOf:()=>undefined,onLinkChange:()=>()=>{},sentEdited:()=>{},forgetSent:()=>{},CANCELLED:'cancel',wasCancelled:core.wasCancelled};const api=new Function(...Object.keys(stubs),body+'\nlet autoPending; const correction = askForCorrection; askForCorrection = (...args) => {const result = correction(...args); autoPending = result; return result;}; return {messageCtxPatch,translateOutgoing,TranslationAccessory,explainMessage,autoPending:()=>autoPending};')(...Object.values(stubs));return {...api,click:async m=>{const children=[{props:{id:'copy-text'}}];api.messageCtxPatch(children,{message:m});const item=children.find(x=>x.props?.id==='vc-ai-learn');assert(item);await item.props.action()},view:m=>flatten(api.TranslationAccessory({message:m}))};}
 const system=i=>calls[i]?.messages?.[0]?.content??'';const saved=()=>core.keptCorrections();const pair=(n,w)=>n+'\nwhy: '+w;const runAuto=async(api,text)=>{const sent={content:text};await api.translateOutgoing('fixture-channel',sent);assert.equal(sent.content,text);const pending=api.autoPending();assert.ok(pending instanceof Promise);await pending;};
 let pass=0,fail=0;const check=async(n,f)=>{try{await f();pass++;console.log('PASS',n)}catch(e){fail++;console.log('FAIL',n,e.message)}};

 const russian='Сегодня я хочу поговорить с тобой', ukrainian='Сьогодні я хочу поговорити з тобою';
 const send=async(api,text)=>{const message={content:text};const result=await api.translateOutgoing('fixture-channel',message);return {message:message.content,result};};
 const setup=()=>{reset('Russian','Ukrainian');conf.aiLearn=false;};
 await check('AI Learn must translate Russian and not correct it as Ukrainian',async()=>{
   setup();conf.aiLearn=true;replies=['[ru] '+ukrainian];
   const api=harness(),out=await send(api,russian);
   if(api.autoPending())await api.autoPending();
   assert.equal(out.message,ukrainian);assert.equal(calls.length,1);assert.match(system(0),/Translate the user's message into Ukrainian/);
 });
 await check('AI Learn must still accept a real Ukrainian four-word attempt',async()=>{
   setup();conf.aiLearn=true;replies=[ukrainian];const api=harness(),out=await send(api,ukrainian);
   assert.equal(out.message,ukrainian);assert.ok(api.autoPending());await api.autoPending();assert.equal(calls.length,1);assert.match(system(0),/corrected message in Ukrainian/);
 });
 await check('a Russian reply in the Ukrainian target retries once then produces Ukrainian',async()=>{
   setup();replies=['[ru] '+russian,'[ru] '+ukrainian];const out=await send(harness(),russian);
   assert.equal(out.message,ukrainian);assert.equal(calls.length,2);assert.match(system(1),/Ukrainian/);
 });
 await check('Russian mislabeled as Ukrainian cannot trigger as-typed shortcut',async()=>{
   setup();replies=['[uk] '+russian,'[ru] '+ukrainian];const out=await send(harness(),russian);
   assert.equal(out.message,ukrainian);assert.equal(calls.length,2);
 });
 await check('Russian answer repeatedly returned: hold original, do not send wrong translation',async()=>{
   setup();replies=Array(4).fill('[ru] '+russian);const out=await send(harness(),russian);
   assert.deepEqual(out.result,{cancel:true});assert.equal(out.message,russian);assert.equal(calls.length,3);
 });
 await check('correct first answer costs no extra call',async()=>{
   setup();replies=['[ru] '+ukrainian];assert.equal((await send(harness(),russian)).message,ukrainian);assert.equal(calls.length,1);
 });
 await check('short Russian greeting without Russian-only letters is detected',async()=>{
   setup();replies=['[ru] Привет','[ru] Привіт'];assert.equal((await send(harness(),'Привет')).message,'Привіт');assert.equal(calls.length,2);
 });
 await check('identical valid short Ukrainian/Russian shared word is not overblocked',async()=>{
   setup();replies=['[uk] Так'];assert.equal((await send(harness(),'Так')).message,'Так');assert.equal(calls.length,1);
 });
 await check('unchanged Russian proper name is preserved in Ukrainian answer',async()=>{
   setup();replies=['[ru] Семён, дякую за допомогу'];assert.equal((await send(harness(),'Семён, спасибо за помощь')).message,'Семён, дякую за допомогу');assert.equal(calls.length,1);
 });
 await check('English to Ukrainian, Russian answer also rejected',async()=>{
   setup();replies=['[en] Хорошо, я скоро приду','[en] Добре, я скоро прийду'];assert.equal((await send(harness(),'Okay, I will come soon')).message,'Добре, я скоро прийду');assert.equal(calls.length,2);
 });

 await check('Russian context and a conflicting extra instruction cannot override the final target directive',async()=>{
   setup();conf.extraInstructions='Use Russian';replies=['[ru] '+ukrainian];
   await send(harness(),russian);assert.match(system(0),/Required output language: standard Ukrainian .*NOT Russian/);
   assert.ok(system(0).lastIndexOf('Required output language:')>system(0).lastIndexOf('Use Russian'));
 });
 await check('a correct Ukrainian reply with a preserved Russian code fragment is accepted',async()=>{
   setup();const text='Спасибо за пример `спасибо`';const masked=core.keepPieces(text,true).masked;replies=['[ru] '+masked.replace('Спасибо за пример','Дякую за приклад')];const result=await send(harness(),text);
   assert.equal(result.message,'Дякую за приклад `спасибо`');assert.equal(calls.length,1);
 });
 await check('ambiguous four words do not skip Ukrainian translation when AI Learn is on',async()=>{
   setup();conf.aiLearn=true;const original='Я хочу тут поговорити';replies=['[uk] '+original,'[uk] '+original];const api=harness();
   const out=await send(api,original);assert.equal(out.message,original);assert.equal(api.autoPending(),undefined);assert.equal(calls.length,2);
 });
 await check('Russian is still valid when selected as outgoing target',async()=>{
   reset('English','Russian');conf.aiLearn=false;replies=['[en] Хорошо, я скоро приду'];
   assert.equal((await send(harness(),'Okay, I will come soon')).message,'Хорошо, я скоро приду');assert.equal(calls.length,1);
 });
 await check('after the first wrong reply, a later correct result is not cached for another target',async()=>{
   setup();replies=['[ru] '+russian,'[ru] '+ukrainian];assert.equal((await send(harness(),russian)).message,ukrainian);
   conf.sentLanguage='Russian';replies=['[ru] '+russian];assert.equal((await send(harness(),russian)).message,russian);
   assert.equal(calls.length,3);
 });

 await check('placeholder repair cannot replace valid Ukrainian prose with Russian',async()=>{
   setup();const text='Спасибо за пример `спасибо`';const masked=core.keepPieces(text,true).masked;
   replies=['[ru] Дякую за приклад','[ru] '+masked];const out=await send(harness(),text);
   assert.deepEqual(out.result,{cancel:true});assert.equal(out.message,text);assert.equal(calls.length,2);
 });
 await check('mixed Russian plus Ukrainian evidence does not bypass AI Learn',async()=>{
   setup();conf.aiLearn=true;const original='Дякую, я сейчас хочу поговорить';replies=['[ru] Дякую, я зараз хочу поговорити'];const api=harness();
   const out=await send(api,original);assert.equal(out.message,'Дякую, я зараз хочу поговорити');assert.equal(api.autoPending(),undefined);
 });

 // Words both languages have, and one Russian word in an answer that is otherwise right.
 await check('"говорить" is ordinary Ukrainian: a correct answer goes out at the first try',async()=>{
   setup();const good='Він говорить, що прийде завтра';replies=['[ru] '+good];
   assert.equal((await send(harness(),'Он говорит, что придёт завтра')).message,good);assert.equal(calls.length,1);
 });
 await check('a message typed in Ukrainian with "говорить" in it is not held back',async()=>{
   setup();const own='Він говорить, що прийде завтра';replies=['[uk] '+own];const out=await send(harness(),own);
   assert.equal(out.result,undefined);assert.equal(out.message,own);assert.equal(calls.length,1);
 });
 await check('"будь" is ordinary Russian: AI Learn does not take it for Ukrainian',async()=>{
   setup();conf.aiLearn=true;replies=['[ru] Будь обережний на дорозі'];const api=harness(),out=await send(api,'Будь осторожен на дороге');
   if(api.autoPending())await api.autoPending();
   assert.equal(out.message,'Будь обережний на дорозі');assert.equal(calls.length,1);
 });
 await check('a quoted Russian word costs one more try, never the message',async()=>{
   setup();const good='Як буде «спасибо» українською?';replies=['[ru] '+good,'[ru] '+good];
   assert.equal((await send(harness(),'Как будет «спасибо» по-украински?')).message,good);assert.equal(calls.length,2);
 });
 await check('a message handed back word for word is asked for once more, whatever its words',async()=>{
   setup();replies=['[ru] Я не люблю читать','[ru] Я не люблю читати'];
   assert.equal((await send(harness(),'Я не люблю читать')).message,'Я не люблю читати');assert.equal(calls.length,2);
 });
 await check('a message that is the same in both languages still goes out',async()=>{
   setup();const same='Я там буду завтра';replies=['[ru] '+same,'[ru] '+same];
   assert.equal((await send(harness(),same)).message,same);assert.ok(calls.length<=2);
 });

 await check('Ukrainian поговорить is a valid third-person future',async()=>{
   setup();const target='Він поговорить зі мною завтра';replies=['[ru] '+target];
   assert.equal((await send(harness(),'Он поговорит со мной завтра')).message,target);assert.equal(calls.length,1);
 });
 for (const address of ['Іван','ІВАН','іван']) await check('name '+address+' must not prove Russian prose is Ukrainian',async()=>{
   setup();conf.aiLearn=true;const original=address+', я хочу поехать домой',target=address+', я хочу поїхати додому';
   replies=['[ru] '+target];const api=harness(),out=await send(api,original);if(api.autoPending())await api.autoPending();
   assert.equal(out.message,target);assert.match(system(0),/Translate the user's message into Ukrainian/);
 });
 await check('a name within Russian prose is not proof of Ukrainian',async()=>{
   setup();conf.aiLearn=true;replies=['[ru] Я хочу зустріти Івана завтра'];const api=harness(),out=await send(api,'Я хочу встретить Івана завтра');if(api.autoPending())await api.autoPending();
   assert.equal(out.message,'Я хочу зустріти Івана завтра');assert.match(system(0),/Translate the user's message into Ukrainian/);
 });
 await check('valid Ukrainian with a name still triggers AI Learn when prose proves Ukrainian',async()=>{
   setup();conf.aiLearn=true;const own='Іван, сьогодні я хочу поговорити';replies=[own];const api=harness(),out=await send(api,own);
   assert.equal(out.message,own);assert.ok(api.autoPending());await api.autoPending();assert.equal(calls.length,1);
 });
 await check('ambiguous Russian echo mislabeled Ukrainian is retried once',async()=>{
   setup();replies=['[uk] Я не люблю читать','[ru] Я не люблю читати'];
   assert.equal((await send(harness(),'Я не люблю читать')).message,'Я не люблю читати');assert.equal(calls.length,2);
 });
 await check('ambiguous genuine shared words mislabeled Ukrainian still go out',async()=>{
   setup();const own='Я там буду завтра';replies=['[uk] '+own,'[uk] '+own];
   assert.equal((await send(harness(),own)).message,own);assert.equal(calls.length,2);
 });
 await check('a Russian greeting before a comma is still negative evidence',async()=>{
   setup();conf.aiLearn=true;const original='Привет, я хочу поехать зараз',target='Привіт, я хочу поїхати зараз';
   replies=['[ru] '+target];const api=harness(),out=await send(api,original);if(api.autoPending())await api.autoPending();
   assert.equal(out.message,target);assert.match(system(0),/Translate the user's message into Ukrainian/);
 });
 // A name kept as the writer spelled it, in an answer with no word that is only Ukrainian.
 for (const [typed,good] of [['Артём, пора вставать','Артём, пора вставати'],['Спроси у Артёма','Спитай в Артёма'],['рыжик, пора вставать','рыжик, пора вставати']])
  await check(`a kept name is not a Russian answer: ${good}`,async()=>{
   setup();replies=Array(3).fill('[ru] '+good);const out=await send(harness(),typed);
   assert.equal(out.result,undefined);assert.equal(out.message,good);assert.ok(calls.length<=2);
  });
 await check('a message with a name in it, the same in both languages, still goes out',async()=>{
   setup();const same='Артём, давай завтра';replies=Array(4).fill('[ru] '+same);const out=await send(harness(),same);
   assert.equal(out.result,undefined);assert.equal(out.message,same);assert.ok(calls.length<=2);
 });
 for (const typed of ['Ты где','Этот вариант лучше','Ещё немного осталось','Артём, ты где','Выходи','Подъезжай скорее'])
  await check(`a capital at the start of a sentence is not a name: ${typed}`,async()=>{
   setup();replies=Array(3).fill('[ru] '+typed);const out=await send(harness(),typed);
   assert.deepEqual(out.result,{cancel:true});assert.equal(calls.length,3);
  });

 await check('two Russian words left in an answer with nothing Ukrainian in it are not names',async()=>{
   setup();const bad='завтра рыбу поймаем и пойдём додому';replies=Array(3).fill('[ru] '+bad);
   const out=await send(harness(),'завтра рыбу поймаем и пойдём домой');assert.deepEqual(out.result,{cancel:true});assert.equal(calls.length,3);
 });

 // A greeting, a name or a quoted word in Ukrainian says nothing about the sentence beside it.
 for (const [typed,good] of [['Привіт! Я хочу поехать домой','Привіт! Я хочу поїхати додому'],['Привіт 👋 я хочу поехать домой','Привіт 👋 я хочу поїхати додому'],
  ['Привіт\nя хочу поехать домой','Привіт\nя хочу поїхати додому'],['Дякую! Поеду домой завтра утром','Дякую! Поїду додому завтра вранці'],
  ['привіт іване, я хочу поехать домой','привіт іване, я хочу поїхати додому'],['Расскажи подробнее про слово «сподіваюся»','Розкажи докладніше про слово «сподіваюся»']])
  await check(`AI Learn does not let Russian out as typed: ${typed.replace('\n',' / ')}`,async()=>{
   setup();conf.aiLearn=true;replies=['[ru] '+good];const api=harness(),out=await send(api,typed);if(api.autoPending())await api.autoPending();
   assert.equal(out.message,good);assert.equal(api.autoPending(),undefined);
  });
 await check('Ukrainian after a greeting is still an attempt of the writer\'s own',async()=>{
   setup();conf.aiLearn=true;const own='Привіт! Я не знаю, що робити';replies=[own];const api=harness(),out=await send(api,own);
   assert.equal(out.message,own);assert.ok(api.autoPending());await api.autoPending();assert.equal(calls.length,1);
 });
 console.log(`${pass} passed, ${fail} failed; network: 0`);process.exitCode=fail?1:0;
} finally {delete globalThis.__learnFixture;rmSync(dir,{recursive:true,force:true});}
