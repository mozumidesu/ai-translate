#!/usr/bin/env bash
# Assemble one channel from exact commits; this command only creates local files.
set -euo pipefail

plugin_sha=${1:?pass exact plugin SHA}
vencord_sha=${2:?pass exact upstream Vencord SHA}
old_build=${3:?pass validated current build ID}
dest=${4:?pass new local output directory}
channel=${5:?pass release or testing}
[[ "$channel" == release || "$channel" == testing ]]
[[ "$plugin_sha" =~ ^[0-9a-f]{40}$ && "$vencord_sha" =~ ^[0-9a-f]{40}$ ]]
[[ "$old_build" =~ ^[0-9a-f]{7}-[0-9a-f]{7}$ ]]
testing_worker="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/testing-worker.mjs"
dest=$(realpath -m "$dest")
[[ ! -e "$dest" ]]
VENCORD_REPO="https://github.com/Vendicated/Vencord.git"
PLUGIN_REPO="https://github.com/mozumidesu/ai-translate.git"
PLUGIN_DIR="src/userplugins/ai-translate"
SITE="https://builds.zolatau.com"
FILES=(patcher.js preload.js renderer.js renderer.css)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
site="$work/site"
mkdir "$site"

fetch_pinned() {
    local repository=$1 sha=$2 target=$3
    mkdir -p "$target"
    git init --quiet "$target"
    git -C "$target" remote add origin "$repository"
    git -C "$target" fetch --quiet --depth 1 origin "$sha"
    git -C "$target" checkout --quiet --detach FETCH_HEAD
}

cat > "$work/header.mjs" <<'JS'
import { readFileSync, writeFileSync } from "fs";

// "site" is this channel's own address, which the script updates itself from;
// "root" is where the files both channels share are, the icon among them.
const [source, script, metadata, build, vencord, plugin, site, root, channel] = process.argv.slice(2);

const SET = {
    "@name": "AI Translate",
    "@namespace": "https://gitlab.com/mozumidesu/ai-translate",
    "@description": "Translate Discord messages with an AI model of your choice. Vencord with the AI Translate plugin inside.",
    "@author": "mozumidesu",
    "@homepageURL": "https://github.com/mozumidesu/ai-translate",
    "@supportURL": "https://github.com/mozumidesu/ai-translate/issues",
    "@updateURL": `${site}/ai-translate.meta.js`,
    "@downloadURL": `${site}/ai-translate.user.js`,
    "@icon": `${root}/favicon.svg`
};

const OPEN = "// ==UserScript==";
const CLOSE = "// ==/UserScript==";

const text = readFileSync(source, "utf8");
const at = text.indexOf(CLOSE);
if (at === -1 || !text.startsWith(OPEN)) throw new Error(`no userscript metadata in ${source}`);

const line = (key, value) => `// ${key.padEnd(15)} ${value}`;

const lines = [];
const written = new Set();

for (const row of text.slice(0, at).split("\n")) {
    const found = row.match(/^\/\/\s+(@[A-Za-z-]+)\s+(.*)$/);

    if (!found) {
        // The opening line, and any blank or prose line inside the block.
        if (row.trim() !== "") lines.push(row);
        continue;
    }

    const [, key, value] = found;

    // Vencord lists @grant and @compatible more than once on purpose. The
    // keys named above are single, and are replaced rather than repeated.
    if (!(key in SET)) lines.push(line(key, value));
    else if (!written.has(key)) {
        written.add(key);
        lines.push(line(key, SET[key]));
    }
}

for (const [key, value] of Object.entries(SET))
    if (!written.has(key)) lines.push(line(key, value));

const header = lines.join("\n") + "\n" + CLOSE + "\n";

const note = [
    "",
    "// Vencord with the AI Translate plugin built into it, made by the build robot",
    "// on GitHub. This is a modified Vencord, not Vencord itself.",
    ...channel === "testing" ? [
        "//",
        "// A testing build: the plugin's main branch, published before it is released,",
        "// so something in it may not work."
    ] : [],
    "//",
    `//   build     ${build}`,
    `//   channel   ${channel}`,
    `//   Vencord   https://github.com/Vendicated/Vencord/tree/${vencord}`,
    `//   plugin    https://github.com/mozumidesu/ai-translate/tree/${plugin}`,
    "//",
    `// GPL-3.0-or-later, the same as both. Licence text: ${root}/LICENSE.txt`,
    ""
].join("\n");

writeFileSync(metadata, header + note);
writeFileSync(script, header + note + text.slice(at + CLOSE.length));
JS

# Builds one channel: Vencord with the plugin at the given ref, laid out in the
# site under the given folder, which is empty for the released channel at the
# root. What was built comes back in BUILD, VENCORD_FULL and PLUGIN_FULL.
build_channel() { # ref, folder on the site, channel name, the build it replaces
    local ref=$1 dir=$2 channel=$3 was=$4
    local root="$work/$channel"

    fetch_pinned "$VENCORD_REPO" "$vencord_sha" "$root/vencord"
    fetch_pinned "$PLUGIN_REPO" "$plugin_sha" "$root/vencord/$PLUGIN_DIR"
    VENCORD_FULL=$(git -C "$root/vencord" rev-parse HEAD)
    PLUGIN_FULL=$(git -C "$root/vencord/$PLUGIN_DIR" rev-parse HEAD)
    [[ "$VENCORD_FULL" == "$vencord_sha" && "$PLUGIN_FULL" == "$plugin_sha" ]]
    BUILD="${VENCORD_FULL:0:7}-${PLUGIN_FULL:0:7}"

    echo "Building the $channel channel as $BUILD."
    cd "$root/vencord"

    # The runner's own Node.js does the build. Should it ever fall behind what
    # Vencord asks for, say so plainly rather than fail somewhere deep inside.
    local have need
    have=$(node -p 'process.versions.node.split(".")[0]')
    need=$(node -p '(String(require("./package.json").engines?.node ?? "").match(/\d+/) ?? [0])[0]')
    echo "Using Node.js $(node --version)."
    if [ "$have" -lt "$need" ]; then
        echo "Vencord needs Node.js $need or newer, and this runner has $have."
        exit 1
    fi

    # The pnpm version Vencord asks for, so its lockfile is read the way it was written.
    local pnpm
    pnpm="$(node -p 'require("./package.json").packageManager || "pnpm"')"
    pnpm="${pnpm%%+*}"
    [[ "$pnpm" =~ ^pnpm@[0-9]+\.[0-9]+\.[0-9]+$ ]]
    npx --yes "$pnpm" install --frozen-lockfile --store-dir "$work/pnpm-store"

    # A copy running in a browser has no build.json on a disk to read, so the
    # name of this build and the channel it came from are written into the
    # plugin here, where both are known. A support report from the browser then
    # names the same things a desktop one would.
    local stamp="$PLUGIN_DIR/core/bridge.ts"
    sed -i "s|^const BROWSER_BUILD = \"web\";\$|const BROWSER_BUILD = \"$BUILD\";|" "$stamp"
    grep -q "const BROWSER_BUILD = \"$BUILD\";" "$stamp" || {
        echo "Could not write the build name into bridge.ts. Has the line moved?"
        exit 1
    }

    # The channel line went in later than the build name, so a branch from
    # before it has none, and this script is fetched from release while it
    # builds main as well: it must not assume the branch is as new as itself.
    # Worth saying, not worth failing a build over, because all it costs is a
    # browser copy that cannot name its channel in a support report.
    sed -i "s|^const BROWSER_CHANNEL: string = \"dev\";\$|const BROWSER_CHANNEL: string = \"$channel\";|" "$stamp"
    grep -q "const BROWSER_CHANNEL: string = \"$channel\";" "$stamp" ||
        echo "No BROWSER_CHANNEL line in bridge.ts on $ref: this build cannot name its channel."

    # The standalone build is the kind Vencord's own installer hands out. Its
    # updater stays off: it would swap these files for plain Vencord and the
    # plugin would be gone. The plugin updates the whole build itself.
    npx --yes "$pnpm" build --standalone --disable-updater

    # The same thing for Discord in a browser tab: Vencord's own userscript
    # build, with the plugin inside. --skip-extension leaves out the two packed
    # browser extensions, which are not handed out yet.
    npx --yes "$pnpm" buildWeb --standalone --skip-extension

    # --- what the site hands out ---

    local out="$site" base="$SITE"
    if [ -n "$dir" ]; then
        out="$site/$dir"
        base="$SITE/$dir"
    fi

    mkdir -p "$out/$BUILD"
    (cd dist && cp "${FILES[@]}" "$out/$BUILD/")

    # The userscript gets a name of its own, its own channel's address to
    # update itself from and a note saying what it is. Two files come out: the
    # script, and the metadata on its own, which is what a userscript manager
    # reads when it checks for a new version, so a daily check costs a few
    # hundred bytes instead of a megabyte.
    node "$work/header.mjs" dist/Vencord.user.js \
        "$out/ai-translate.user.js" "$out/ai-translate.meta.js" \
        "$BUILD" "$VENCORD_FULL" "$PLUGIN_FULL" "$base" "$SITE" "$channel"

    local made
    made=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    printf '{"build":"%s","channel":"%s","vencord":"%s","plugin":"%s","date":"%s"}\n' \
        "$BUILD" "$channel" "$VENCORD_FULL" "$PLUGIN_FULL" "$made" > "$out/build.json"

    # A download that began a moment ago still has somewhere to finish: the
    # build that was on the site stays beside the new one. Whole, or not at all.
    if [ -n "$was" ] && [ "$was" != "$BUILD" ]; then
        mkdir -p "$out/$was"
        for name in "${FILES[@]}"; do
            curl -fsSL --retry 2 --max-time 90 -o "$out/$was/$name" "$base/$was/$name"
            test -s "$out/$was/$name"
        done
    fi
}

if [[ "$channel" == testing ]]; then
    build_channel main testing testing "$old_build"
    [[ ! -e "$dest" ]]
    mkdir "$dest"
    cp -R "$site" "$dest/"
    cp "$testing_worker" "$dest/worker.js"
    printf 'Testing package only: %s (%s)\n' "$BUILD" "$dest"
    exit 0
fi
build_channel release "" release "$old_build"
release_clone="$work/release/vencord/$PLUGIN_DIR"
cp "$release_clone/LICENSE" "$site/LICENSE.txt"
cp "$release_clone/install/install.ps1" "$site/install.ps1"
cp "$release_clone/install/install.sh" "$site/install.sh"

# Copies installed before the rename still ask for the old name. The line
# below can go once nobody is running one of those any more.
if [ -f "$site/build.json" ]; then
    cp "$site/build.json" "$site/ait-build.json"
fi

# Whether a channel was rebuilt or brought over, what it is handing out is
# written in its own build.json, and that is where the page below reads it.
field() { # file under the site, key
    [ -f "$site/$1" ] || return 0
    sed -n "s/.*\"$2\" *: *\"\([^\"]*\)\".*/\1/p" "$site/$1"
}

release_build=$(field build.json build)
release_date=$(field build.json date)
release_vencord_full=$(field build.json vencord)
release_plugin_full=$(field build.json plugin)

# The page a person sees. It names the exact source every file here was built
# from, which is what the licence asks of whoever hands out the files.
list=""
for name in "${FILES[@]}"; do
    list="$list
  <li><a href=\"$release_build/$name\">$name</a></li>"
done

shown=""
if [ -n "$release_date" ]; then
    shown=$(date -u -d "$release_date" "+%-d %B %Y, %H:%M UTC")
fi

testing_block='<h2>Testing builds</h2><p><a href="/testing/">Open the separate testing channel.</a></p>'

# The plugin's own mark, the one translate.zolatau.com wears: the page wears it,
# and so do the browser tab and the userscript.
MARK='<svg class="mark" viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#C4B5FD"/><stop offset=".45" stop-color="#A78BFA"/><stop offset="1" stop-color="#7C5CF0"/></linearGradient></defs><rect x="4" y="4" width="112" height="112" rx="30" fill="url(#g)"/><svg x="29" y="29" width="62" height="62" viewBox="0 96 960 960"><path fill="#FFFFFF" d="m475 976 181-480h82l186 480h-87l-41-126H604l-47 126h-82Zm151-196h142l-70-194h-2l-70 194Zm-466 76-55-55 204-204q-38-44-67.5-88.5T190 416h87q17 33 37.5 62.5T361 539q45-47 75-97.5T487 336H40v-80h280v-80h80v80h280v80H567q-22 69-58.5 135.5T419 598l98 99-30 81-127-122-200 200Z"/></svg></svg>'
printf '%s\n' "$MARK" > "$site/favicon.svg"

# The page stands in zolatau.com's world: the same dunes, sky, fonts and theme.
# Pictures and fonts are zolatau.com's own files, so they usually come from the
# cache; if that site is ever down, this page is still complete, only plainer.
# The page is an unquoted heredoc: a dollar sign or a backquote in its CSS or
# script would be read by the shell.
ZL="https://zolatau.com/assets"

cat > "$site/index.html" <<HTML
<!doctype html>
<html lang="en" data-zl-theme="dark">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#0B0814">
<link rel="icon" type="image/svg+xml" href="favicon.svg">
<link rel="preload" href="$ZL/fonts/dela-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="$ZL/fonts/onest-latin.woff2" as="font" type="font/woff2" crossorigin>
<title>AI Translate builds</title>
<script>
/* the theme chosen on zolatau.com, which every page of the domain shares, night unless day was chosen; and its dunes,
   asked for at once at the sizes zolatau.com asks for, so the browser already has them */
(function () {
  var m = document.cookie.match(/(?:^|; )zl-theme=([^;]*)/), night = !m || m[1] !== "light";
  if (!night) {
    document.documentElement.setAttribute("data-zl-theme", "light");
    document.querySelector('meta[name="theme-color"]').content = "#ECEBF8";
  }
  window.zlDune = function (layer) {
    var n = "$ZL/img/world/" + layer + (night ? "-night-" : "-day-");
    return { srcset: n + "1600.webp 1600w, " + n + "3200.webp 3200w", sizes: "(orientation: portrait) 170vh, 110vw" };
  };
  ["far", "mid", "near"].forEach(function (layer) {
    var d = window.zlDune(layer), l = document.createElement("link");
    l.rel = "preload"; l.as = "image"; l.setAttribute("imagesrcset", d.srcset); l.setAttribute("imagesizes", d.sizes);
    document.head.appendChild(l);
  });
})();
</script>
<style>
  @font-face { font-family: "ZL Display"; src: url($ZL/fonts/dela-latin.woff2) format("woff2"); font-display: swap; }
  @font-face { font-family: "ZL Text"; src: url($ZL/fonts/onest-latin.woff2) format("woff2"); font-weight: 100 900; font-display: swap; }
  @font-face { font-family: "ZL Mono"; src: url($ZL/fonts/martian-latin.woff2) format("woff2"); font-weight: 100 800; font-display: swap; }
  :root {
    color-scheme: dark;
    --bg: #0B0814; --ink: #EEE9FF; --ink-2: #CDC5EA; --ink-3: #9C94BE; --ink-head: #EEE9FF;
    --acc: #A78BFA; --acc-text: #C4B5FD; --line: rgba(238, 233, 255, .12); --line-strong: rgba(238, 233, 255, .24);
    --glass-line: rgba(238, 233, 255, .13); --glass-hi: rgba(255, 255, 255, .07); --shadow-c: rgba(0, 0, 0, .65);
    --code: rgba(9, 6, 16, .55);
    --sky: linear-gradient(180deg, #030209 0%, #080517 26%, #120B2C 42%, #24133F 55%, #311B54 64%, #311B54 100%);
    --text: "ZL Text", system-ui, -apple-system, "Segoe UI", sans-serif;
    --mono: "ZL Mono", ui-monospace, "Cascadia Mono", SFMono-Regular, Menlo, Consolas, monospace;
    --ease: cubic-bezier(.2, .7, .1, 1);
  }
  :root[data-zl-theme="light"] {
    color-scheme: light;
    --bg: #ECEBF8; --ink: #262C5E; --ink-2: #40477D; --ink-3: #5A6094; --ink-head: #343C72;
    --acc: #4158D6; --acc-text: #3447BF; --line: rgba(38, 44, 94, .14); --line-strong: rgba(38, 44, 94, .26);
    --glass-line: rgba(38, 44, 94, .14); --glass-hi: rgba(255, 255, 255, .75); --shadow-c: rgba(36, 44, 110, .32);
    --code: rgba(247, 247, 253, .62);
    --sky: linear-gradient(180deg, #6F8EE0 0%, #93A9EC 26%, #BFC5F2 44%, #E3DCF7 56%, #EEE9FA 66%, #EEE9FA 100%);
  }
  * { box-sizing: border-box; }
  html { background: var(--bg); }
  body { margin: 0; color: var(--ink); font: 16px/1.65 var(--text); -webkit-font-smoothing: antialiased; }

  /* the world: as tall as the screen with a phone's toolbars hidden, so they never move it */
  .world { position: fixed; inset: 0 0 auto; height: 100vh; height: 100lvh; overflow: hidden; pointer-events: none; background: var(--bg); }
  .sky { position: absolute; left: 0; right: 0; top: -70%; height: 170%; background: var(--sky); will-change: transform; }
  .stars { position: absolute; left: 0; top: 0; width: 100%; }
  :root[data-zl-theme="light"] .stars { display: none; }
  /* the moon or the sun stands at the far end of the mark's row, where no text reaches it */
  .orb { position: absolute; top: calc(4.5rem + 32px); left: calc(50% + min(19.25rem, 50% - 1.25rem) - var(--w) / 2); width: var(--w); aspect-ratio: 1; border-radius: 50%; transform: translate(-50%, -50%); }
  .orb::before { content: ""; position: absolute; inset: -120%; border-radius: 50%; }
  .moon { --w: clamp(48px, 5vw, 64px); background: radial-gradient(circle at 38% 36%, #FBF8FF 0 30%, #E6E0F7 48%, #CFC6EE 66%, rgba(207, 198, 238, 0) 71%); }
  .moon::before { background: radial-gradient(circle, rgba(200, 190, 255, .4), rgba(160, 140, 240, .12) 38%, rgba(150, 130, 230, 0) 64%); }
  .sun { --w: clamp(56px, 6vw, 80px); background: radial-gradient(circle, #FFFBF2 0 52%, #FFE9CF 62%, rgba(255, 225, 205, 0) 72%); }
  .sun::before { inset: -160%; background: radial-gradient(circle, rgba(255, 240, 215, .75), rgba(255, 214, 200, .28) 32%, rgba(255, 200, 200, 0) 64%); }
  :root[data-zl-theme="dark"] .sun, :root[data-zl-theme="light"] .moon { display: none; }
  .dune { position: absolute; left: -5%; right: -5%; bottom: 0; height: calc(110vw / 2.37); min-height: 64vh; will-change: transform; }
  .dune img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: 50% 100%; }
  .dune img:not([src]):not([srcset]) { visibility: hidden; }

  main { position: relative; max-width: 41rem; margin: 0 auto; padding: 4.5rem 1.25rem 5rem; }
  .mark { width: 64px; height: 64px; display: block; filter: drop-shadow(0 14px 26px rgba(124, 92, 240, .45)); }
  h1 { font: 400 clamp(2.3rem, 7vw, 3.4rem)/1.02 "ZL Display", var(--text); letter-spacing: -.01em; color: var(--ink-head); margin: 1.6rem 0 1.2rem; text-wrap: balance; }
  h2 { font: 400 11px/1.4 var(--mono); text-transform: uppercase; letter-spacing: .1em; color: var(--ink-3); margin: 2.8rem 0 .9rem; }
  p { color: var(--ink-2); margin: 0 0 1rem; }
  a { color: var(--acc-text); text-decoration: none; border-bottom: 1px solid color-mix(in srgb, var(--acc-text) 35%, transparent); transition: color .3s, border-color .3s; }
  a:hover { color: var(--ink); border-bottom-color: var(--ink); }
  a:focus-visible { outline: 2px solid var(--acc); outline-offset: 3px; border-radius: 4px; }
  code { font-family: var(--mono); font-size: .86em; }
  .card {
    position: relative; padding: 1.4rem 1.6rem; border-radius: 28px;
    background: color-mix(in srgb, var(--bg) 30%, transparent);
    backdrop-filter: blur(26px) saturate(1.25); -webkit-backdrop-filter: blur(26px) saturate(1.25);
    box-shadow: inset 0 0 0 1px var(--glass-line), inset 0 1px 0 var(--glass-hi), 0 24px 60px -30px var(--shadow-c);
  }
  .build { font: 500 1.1rem/1.4 var(--mono); color: var(--ink-head); overflow-wrap: anywhere; }
  .when { color: var(--ink-3); font-size: .85rem; margin-top: .2rem; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: .5rem; }
  .files { margin-top: 1.1rem; padding-top: 1.1rem; border-top: 1px solid var(--line); }
  .files li::before { content: "↓"; color: var(--acc); margin-right: .6rem; }
  .src li { color: var(--ink-3); }
  .bare { margin: 0; padding: 0; border: 0; }
  pre { margin: .6rem 0 0; padding: .8rem 1rem; overflow-x: auto; background: var(--code); box-shadow: inset 0 0 0 1px var(--line-strong); border-radius: 14px; scrollbar-width: thin; }
  pre code { color: var(--ink); }
  .note { margin: 1.1rem 0 0; font-size: .93rem; }
  .note + .note { margin-top: .6rem; }
  footer { margin-top: 3rem; padding-top: 1.5rem; border-top: 1px solid var(--line); color: var(--ink-3); font-size: .87rem; }
  footer p { color: inherit; }
  .in { animation: in .9s var(--ease) both; animation-delay: calc(var(--i, 0) * 90ms); }
  @keyframes in { from { opacity: 0; transform: translateY(18px); filter: blur(10px); } }
  @media (prefers-reduced-motion: reduce) { .in { animation: none; } }
</style>

<div class="world" aria-hidden="true">
  <div class="sky"></div>
  <canvas class="stars"></canvas>
  <div class="orb moon"></div>
  <div class="orb sun"></div>
  <div class="dune" data-layer="far"><img alt="" data-src="far"></div>
  <div class="dune" data-layer="mid"><img alt="" data-src="mid"></div>
  <div class="dune" data-layer="near"><img alt="" data-src="near"></div>
</div>

<main>
<div class="in">$MARK</div>

<h1 class="in" style="--i:1">AI Translate builds</h1>

<div class="in" style="--i:2">
<p><a href="https://github.com/mozumidesu/ai-translate">AI Translate</a> is a Vencord plugin that
translates Discord messages with an AI model of your choice. Vencord only runs plugins that were
built into it, so what is here is Vencord with the plugin already inside.</p>

<p>The plugin itself, its instructions and the install command live on GitHub. These files are what
the install command and the plugin's own updater download, and there is nothing here to fetch by
hand.</p>
</div>

<h2>Newest build</h2>
<div class="card">
  <div class="build">$release_build</div>
  <div class="when">built $shown</div>
  <ul class="files">$list
    <li><a href="build.json">build.json</a></li>
  </ul>
</div>

<h2>In the browser</h2>
<div class="card">
  <ul class="files bare">
    <li><a href="ai-translate.user.js">ai-translate.user.js</a></li>
  </ul>
  <p class="note">Discord in a browser tab, with the plugin, as a userscript. Install it in
  Tampermonkey and open <code>discord.com</code>; it keeps itself up to date from here.</p>
  <p class="note">Inside it is the same Vencord as above, so switch off the Vencord Web extension
  if you have it: two of them in one tab do not get along. Tampermonkey is the one to use, and
  under Firefox it is the only one that can do this at all.</p>
</div>

$testing_block

<h2>Testing builds</h2>
<p>For a browser tab, <a href="testing/ai-translate.user.js">download the testing userscript</a>. Desktop users can select the testing update channel in the plugin.</p>

<h2>Built from</h2>
<ul class="src">
  <li>Vencord <a href="https://github.com/Vendicated/Vencord/tree/$release_vencord_full"><code>${release_vencord_full:0:7}</code></a></li>
  <li>AI Translate <a href="https://github.com/mozumidesu/ai-translate/tree/$release_plugin_full"><code>${release_plugin_full:0:7}</code></a></li>
  <li>The build steps <a href="https://github.com/mozumidesu/ai-translate/blob/release/build/github.sh"><code>build/github.sh</code></a></li>
</ul>

<footer>GPL-3.0-or-later, the same as Vencord and AI Translate: <a href="LICENSE.txt">LICENSE.txt</a>.
The complete source these files were built from is linked above.</footer>
</main>

<script>
(function () {
  "use strict";
  var root = document.documentElement, night = root.getAttribute("data-zl-theme") !== "light";
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  document.querySelectorAll(".dune img").forEach(function (img) {
    var d = window.zlDune(img.getAttribute("data-src"));
    img.sizes = d.sizes; img.srcset = d.srcset;
  });

  /* the stars of zolatau.com: the same seed, so the same sky */
  var cv = document.querySelector(".stars");
  if (night && cv && cv.getContext) {
    var dpr = Math.min(devicePixelRatio || 1, 2), w = innerWidth, h = Math.max(innerHeight, screen.height || 0);
    cv.width = w * dpr; cv.height = h * dpr; cv.style.height = h + "px";
    var x = cv.getContext("2d"), seed = 0x2F6E2B1;
    var rnd = function () { seed = (seed + 0x6D2B79F5) | 0; var t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    x.scale(dpr, dpr);
    for (var i = 0, count = Math.round(w * h / 5200); i < count; i++) {
      var sx = rnd() * w, sy = Math.pow(rnd(), 1.6) * h * .78, r = rnd() < .06 ? 1.6 : .5 + rnd() * .8, a = .35 + rnd() * .65;
      if (r > 1.2) {
        var g = x.createRadialGradient(sx, sy, 0, sx, sy, r * 5);
        g.addColorStop(0, "rgba(235,228,255," + a * .5 + ")"); g.addColorStop(1, "rgba(235,228,255,0)");
        x.fillStyle = g; x.beginPath(); x.arc(sx, sy, r * 5, 0, 7); x.fill();
      }
      x.fillStyle = "rgba(245,240,255," + a + ")"; x.beginPath(); x.arc(sx, sy, r, 0, 7); x.fill();
    }
  }

  /* the ascent: as the page scrolls the dunes sink and the sky deepens, at about a third of zolatau.com's
     pace; this page is barely longer than a screen, and at its pace the whole world slid behind the text */
  if (reduce) return;
  var L = [[".dune[data-layer=far]", .1], [".dune[data-layer=mid]", .17], [".dune[data-layer=near]", .27]].map(function (l) { return [document.querySelector(l[0]), l[1]]; });
  /* the screen is measured once per width, so a phone's toolbar coming and going does not shake the dunes */
  var sky = document.querySelector(".sky"), VH = innerHeight, W = innerWidth, busy = 0;
  var place = function () {
    busy = 0;
    var y = scrollY, p = Math.min(1, y / (VH * 1.7)), all = Math.min(1, y / Math.max(1, root.scrollHeight - innerHeight));
    L.forEach(function (l) { l[0].style.transform = "translate3d(0," + (p * VH * l[1]).toFixed(1) + "px,0)"; });
    sky.style.transform = "translate3d(0," + (all * VH * .2).toFixed(1) + "px,0)";
  };
  addEventListener("scroll", function () { if (!busy) busy = requestAnimationFrame(place); }, { passive: true });
  addEventListener("resize", function () { if (innerWidth !== W) { W = innerWidth; VH = innerHeight; } place(); });
  place();
})();
</script>
HTML
# --- publishing ---

# Hands out the files and nothing else, but for /install, which hands each
# system its own installer, and for a browser asking for something that is not
# there, which is shown zolatau.com's 404 page. A file that exists is served before this runs, so
# /install.ps1 and /install.sh never reach it. The /builds/ prefix is
# understood too, so the same Worker can sit behind translate.zolatau.com/builds/
# one day. test/worker.mjs runs this very text.
cat > "$work/worker.js" <<'JS'
// Where a browser opening /install is sent: the page that shows the commands.
const INSTALL_PAGE = "https://zolatau.com/discord/#install";

// Said to anything that is neither PowerShell, curl, wget nor a browser. A
// script guessed for it could run in the wrong shell, so it gets both commands.
const UNKNOWN = `This address hands each system its own AI Translate installer, and could not tell which one asked.
Windows, in PowerShell:  irm https://builds.zolatau.com/install.ps1 | iex
macOS and Linux:         sh -c "$(curl -fsSL https://builds.zolatau.com/install.sh)"
`;

// PowerShell's irm names itself (WindowsPowerShell/5.1, PowerShell/7) after a
// Mozilla/ like a browser's, so it is asked about first.
function installerFor(agent) {
    if (/PowerShell\//i.test(agent)) return "/install.ps1";
    if (/^(curl|wget)/i.test(agent)) return "/install.sh";
    if (/^Mozilla\//.test(agent)) return "page";
    return "";
}

// One address, two scripts: no cache may keep one and hand it to the other.
const NO_STORE = { "Vary": "User-Agent", "Cache-Control": "private, no-store" };

async function install(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, { status: 405, headers: { "Allow": "GET, HEAD", ...NO_STORE } });
    }

    const file = installerFor(request.headers.get("User-Agent") || "");
    if (file === "page") {
        return new Response(null, { status: 302, headers: { "Location": INSTALL_PAGE, ...NO_STORE } });
    }
    if (!file) {
        return new Response(request.method === "HEAD" ? null : UNKNOWN,
            { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE } });
    }

    // A bare request, so no If-None-Match can turn into a 304 for the other script.
    const asset = await env.ASSETS.fetch(new Request(new URL(file, request.url), { method: request.method }));
    const response = new Response(asset.body, asset);
    response.headers.delete("ETag");
    response.headers.delete("Last-Modified");
    for (const [name, value] of Object.entries(NO_STORE)) response.headers.set(name, value);
    return response;
}

// A browser opening an address with nothing behind it is shown zolatau.com's own
// "not found" page rather than its bare error; anything else gets the plain 404.
// The page names its styles, fonts and script from the root, so they are sent there.
const LOST_PAGE = "https://zolatau.com/404";

async function lost(request, missing) {
    if (request.method !== "GET" || !/\btext\/html\b/.test(request.headers.get("Accept") || "")) return missing;
    try {
        const page = await fetch(LOST_PAGE, { headers: { "Accept": "text/html" } });
        if (!(page.ok || page.status === 404) || !/^text\/html/.test(page.headers.get("Content-Type") || "")) return missing;
        const html = (await page.text()).replace(/(\s(?:href|src))="\/(?!\/)/g, '$1="https://zolatau.com/');
        return new Response(html, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    } catch {
        return missing;
    }
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        if (url.pathname === "/builds" || url.pathname.startsWith("/builds/")) {
            url.pathname = url.pathname.slice("/builds".length) || "/";
            request = new Request(url, request);
        }

        if (url.pathname === "/install" || url.pathname === "/install/") {
            return install(request, env);
        }

        const response = await env.ASSETS.fetch(request);
        return response.status === 404 ? lost(request, response) : response;
    }
};
JS

[[ ! -e "$dest" ]]
mkdir "$dest"
cp -R "$site" "$dest/"
cp "$work/worker.js" "$dest/"
printf 'Stable package only: %s (%s)\n' "$release_build" "$dest"
