import { execFileSync } from 'node:child_process';
import { planStable } from './stable-candidate.mjs';
import { pathToFileURL } from 'node:url';
const host='https://builds.zolatau.com';
const plugin='https://github.com/mozumidesu/ai-translate.git';
const upstream='https://github.com/Vendicated/Vencord.git';
const sha=/^[a-f0-9]{40}$/;
const branch=ref=>'refs/heads/'+ref;
export function planChannel(channel, manifest, pluginCommit, upstreamCommit) {
  if(!['testing','release'].includes(channel)||manifest?.channel!==channel) throw Error('Wrong publication channel');
  // The same manifest validation applies to both lanes, with channel checked above.
  return planStable({...manifest,channel:'release'},pluginCommit,upstreamCommit);
}
function getCommit(repo, ref) {
  const [id, actual]=execFileSync('git',['ls-remote','--exit-code',repo,branch(ref)],{encoding:'utf8',timeout:20000}).trim().split(/\s+/);
  if(actual!==branch(ref)||!sha.test(id)) throw Error('Invalid source ref: '+ref);
  return id;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [channel,eventCommit]=process.argv.slice(2);
  if(!['testing','release'].includes(channel))throw Error('One channel required');
  const current=getCommit(plugin,channel==='testing'?'main':'release');
  if(channel==='testing'&&eventCommit!==current){console.log(JSON.stringify({needsBuild:false,superseded:true}));process.exit(0);}
  const url=host+(channel==='testing'?'/testing':'')+'/build.json';
  const live=JSON.parse(execFileSync('curl',['-fsS','--retry','2','--max-time','20','-H','Cache-Control: no-cache',url],{encoding:'utf8',timeout:80000}));
  const plan=planChannel(channel,live,current,getCommit(upstream,'main'));
  console.log(JSON.stringify({...plan,pluginChanged:live.plugin!==current}));
}
