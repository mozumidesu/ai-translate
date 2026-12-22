import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const origin = 'https://builds.zolatau.com';
const pluginRepo = 'https://github.com/mozumidesu/ai-translate.git';
const upstreamRepo = 'https://github.com/Vendicated/Vencord.git';
const sha = /^[a-f0-9]{40}$/;
const date = /^\d{4}-\d{2}-\d{2}T/;

export function planStable(manifest, releaseCommit, vencordCommit) {
  if (!sha.test(releaseCommit) || !sha.test(vencordCommit)) throw Error('Stable source commit unresolved');
  if (manifest?.channel !== 'release' || !sha.test(manifest.plugin) || !sha.test(manifest.vencord)
      || manifest.build !== label(manifest.plugin, manifest.vencord)
      || !date.test(manifest.date) || !Number.isFinite(Date.parse(manifest.date))) {
    throw Error('Live stable manifest not validated; do not publish');
  }
  const needsBuild = releaseCommit !== manifest.plugin || vencordCommit !== manifest.vencord;
  const target = label(releaseCommit, vencordCommit);
  if (needsBuild && target === manifest.build) throw Error('Stable build label collision; do not overwrite immutable files');
  return {
    needsBuild,
    existing: manifest.build,
    target,
    releaseCommit,
    vencordCommit,
  };
}
function label(plugin, vencord) { return vencord.slice(0, 7) + '-' + plugin.slice(0, 7); }
function ref(repository, refName) {
  const full = 'refs/heads/' + refName;
  const [commit, actual] = execFileSync('git', ['ls-remote','--exit-code',repository,full], {
    encoding:'utf-8', timeout:20000,
  }).trim().split(/\s+/);
  if (actual !== full || !sha.test(commit)) throw Error('Unresolved ' + refName);
  return commit;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const manifest = JSON.parse(execFileSync('curl', [
    '-fsS','--max-time','15','-H','Cache-Control: no-cache',origin+'/build.json',
  ], {encoding:'utf-8',timeout:20000}));
  const release = ref(pluginRepo,'release');
  const upstream = ref(upstreamRepo,'main');
  console.log(JSON.stringify(planStable(manifest,release,upstream)));
}
