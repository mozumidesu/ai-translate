/*
 * AI Translate — the Worker that hands out builds.zolatau.com.
 *
 * build/github.sh writes the Worker and deploys it, so nothing of it was ever
 * run before it went live. This cuts that very text out of the script and
 * runs it beside a fake of the static assets it serves: /install hands
 * PowerShell the Windows installer and curl or wget the macOS and Linux one,
 * sends a browser to the page with the commands, and tells anything else both
 * commands rather than guess. Whatever answers, no cache may keep it for
 * another system. Every other path is the assets' own answer, untouched, but
 * for a browser opening one with nothing behind it: that is shown zolatau.com's
 * 404 page, with what it names from the root asked of zolatau.com.
 *
 * Run it from the plugin folder:  node test/worker.mjs
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { pathToFileURL } from "url";

const here = new URL(".", import.meta.url).pathname;
const robot = readFileSync(join(here, "..", "build", "github.sh"), "utf8");

const start = "cat > \"$work/worker.js\" <<'JS'\n";
const from = robot.indexOf(start);
if (from < 0) throw new Error("build/github.sh no longer writes worker.js the way this cuts it out");
const source = robot.slice(from + start.length, robot.indexOf("\nJS\n", from) + 1);

const dir = mkdtempSync(join(tmpdir(), "ait-worker-"));
writeFileSync(join(dir, "worker.mjs"), source);
const worker = (await import(pathToFileURL(join(dir, "worker.mjs")).href)).default;
rmSync(dir, { recursive: true, force: true });

const PS1 = "# AI Translate - install, update or remove it, on Windows.\n";
const SH = "#!/bin/sh\n# AI Translate - install, update or remove it, on macOS and Linux.\n";

// Static assets as Cloudflare serves them, measured on the live site: .sh as
// application/x-sh, .ps1 with no type at all, each with an ETag.
const files = {
    "/install.ps1": { body: PS1, headers: { "ETag": '"ps1"', "Cache-Control": "public, max-age=0, must-revalidate" } },
    "/install.sh": { body: SH, headers: { "ETag": '"sh"', "Content-Type": "application/x-sh", "Cache-Control": "public, max-age=0, must-revalidate" } },
    "/build.json": { body: "{}", headers: { "Content-Type": "application/json" } },
};
const asked = [];
const env = {
    ASSETS: {
        async fetch(request) {
            const path = new URL(request.url).pathname;
            asked.push(request);
            const file = files[path];
            if (!file) return new Response("Not Found", { status: 404 });
            if (request.headers.get("If-None-Match") === file.headers.ETag) {
                return new Response(null, { status: 304, headers: file.headers });
            }
            return new Response(request.method === "HEAD" ? null : new TextEncoder().encode(file.body), { headers: file.headers });
        },
    },
};

const agents = {
    "Windows PowerShell 5.1": "Mozilla/5.0 (Windows NT; Windows NT 10.0; en-US) WindowsPowerShell/5.1.19041.4648",
    "PowerShell 7": "Mozilla/5.0 (Windows NT 10.0; Microsoft Windows 10.0.26100; en-US) PowerShell/7.4.6",
    "curl": "curl/8.7.1",
    "wget": "Wget/1.21.4",
    "wget2": "wget2/2.1.0",
    "Chrome": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Firefox": "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
    "Safari": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    "Python": "python-requests/2.32.3",
    "empty": "",
};

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
    if (ok) passed++;
    else {
        failed++;
        console.log(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
    }
}

async function get(path, agent, init = {}) {
    const headers = new Headers(init.headers);
    if (agent !== undefined && agent !== null) headers.set("User-Agent", agent);
    asked.length = 0;
    return worker.fetch(new Request(`https://builds.zolatau.com${path}`, { ...init, headers }), env);
}

function cacheSafe(name, response) {
    check(`${name}: Vary: User-Agent`, response.headers.get("Vary") === "User-Agent", response.headers.get("Vary"));
    check(`${name}: kept by no cache`, /\bno-store\b/.test(response.headers.get("Cache-Control") || "")
        && /\bprivate\b/.test(response.headers.get("Cache-Control") || ""), response.headers.get("Cache-Control"));
    check(`${name}: carries no ETag`, !response.headers.has("ETag"));
}

for (const path of ["/install", "/install/", "/builds/install"]) {
    for (const [who, agent] of Object.entries(agents)) {
        const name = `${path} for ${who}`;
        const response = await get(path, agent);
        const body = await response.text();
        if (who.includes("PowerShell")) {
            check(`${name}: 200`, response.status === 200, response.status);
            check(`${name}: the Windows installer`, body === PS1);
            check(`${name}: no type it did not have`, !response.headers.has("Content-Type"), response.headers.get("Content-Type"));
        } else if (/^(curl|wget)/.test(who)) {
            check(`${name}: 200`, response.status === 200, response.status);
            check(`${name}: the macOS and Linux installer`, body === SH);
            check(`${name}: its type`, response.headers.get("Content-Type") === "application/x-sh");
        } else if (["Chrome", "Firefox", "Safari"].includes(who)) {
            check(`${name}: 302`, response.status === 302, response.status);
            check(`${name}: to the install page`, response.headers.get("Location") === "https://zolatau.com/discord/#install",
                response.headers.get("Location"));
        } else {
            check(`${name}: 400`, response.status === 400, response.status);
            check(`${name}: both commands`, body.includes("irm https://builds.zolatau.com/install.ps1 | iex")
                && body.includes('sh -c "$(curl -fsSL https://builds.zolatau.com/install.sh)"'), body);
            check(`${name}: plain text`, response.headers.get("Content-Type") === "text/plain; charset=utf-8");
            check(`${name}: no em dash`, !body.includes("—"));
        }
        cacheSafe(name, response);
    }
}

// No User-Agent header at all is the same as an empty one.
{
    const response = await get("/install", null);
    check("/install with no User-Agent: 400", response.status === 400, response.status);
    cacheSafe("/install with no User-Agent", response);
}

// A copy of one script cached under /install must never be revalidated into
// the other: the request for the asset goes without conditions.
{
    const response = await get("/install", agents.curl, { headers: { "If-None-Match": '"sh"', "If-Modified-Since": "Sat, 05 Dec 2026 00:00:00 GMT" } });
    check("/install with If-None-Match: 200, not 304", response.status === 200, response.status);
    check("/install with If-None-Match: the script in full", (await response.text()) === SH);
    check("/install asks the assets with no conditions", asked.length === 1
        && !asked[0].headers.has("If-None-Match") && !asked[0].headers.has("If-Modified-Since"));
}

// HEAD answers as GET would, without a body.
{
    const response = await get("/install", agents["PowerShell 7"], { method: "HEAD" });
    check("HEAD /install: 200", response.status === 200, response.status);
    check("HEAD /install: no body", (await response.text()) === "");
    check("HEAD /install: asked the assets with HEAD", asked[0]?.method === "HEAD");
    cacheSafe("HEAD /install", response);
}

{
    const response = await get("/install", agents.curl, { method: "POST", body: "x" });
    check("POST /install: 405", response.status === 405, response.status);
    check("POST /install: says what is allowed", response.headers.get("Allow") === "GET, HEAD");
}

// The old addresses: installed copies, old docs and the README until now.
// Cloudflare serves a file that exists before the Worker runs, but should it
// ever reach the Worker, it is the file whoever asks.
for (const [path, body] of [["/install.ps1", PS1], ["/install.sh", SH], ["/builds/install.sh", SH]]) {
    for (const [who, agent] of Object.entries(agents)) {
        const response = await get(path, agent);
        check(`${path} for ${who}: 200`, response.status === 200, response.status);
        check(`${path} for ${who}: the same file`, (await response.text()) === body);
        check(`${path} for ${who}: its own ETag kept`, response.headers.has("ETag"));
    }
}

// Paths near /install are not it.
for (const path of ["/installer", "/install.txt", "/testing/install", "/x/install"]) {
    const response = await get(path, agents.curl);
    check(`${path}: left to the assets`, response.status === 404, response.status);
}
{
    const response = await get("/build.json", agents["Windows PowerShell 5.1"]);
    check("/build.json: left to the assets", response.status === 200 && (await response.text()) === "{}");
}

// An address with nothing behind it. A browser is shown zolatau.com's own 404
// page, as zolatau.com serves it at /404, with every path from the root pointed
// there, since this host has none of its styles, fonts or script; the page's
// links within itself stay. Anything else, or a zolatau.com that does not
// answer with that page, gets the assets' plain 404.
const LOST = `<!doctype html>
<html lang="en" data-zl-theme="dark">
<head>
<title>Page not found</title>
<link rel="icon" href="/assets/img/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/assets/fonts/dela-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/css/site.css">
<script src="/assets/js/site.js" defer></script>
</head>
<body data-page="lost">
<svg><symbol id="i-arrow"></symbol></svg><a class="skip" href="#main">Skip to content</a>
<div class="dune"><img class="d" alt="" data-src="far-day"></div>
<main id="main"><svg><use href="#i-arrow"/></svg><a class="btn" data-link="home" href="https://zolatau.com/">Home page</a></main>
</body>
</html>
`;
const zolatau = { status: 200, type: "text/html; charset=utf-8", body: LOST, fail: false };
const fetched = [];
globalThis.fetch = async (url, init) => {
    fetched.push({ url: String(url), accept: new Headers(init?.headers).get("Accept") });
    if (zolatau.fail) throw new TypeError("fetch failed");
    return new Response(zolatau.body, { status: zolatau.status, headers: { "Content-Type": zolatau.type } });
};
const NAVIGATE = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8";

async function open(path, agent, init = {}) {
    fetched.length = 0;
    return get(path, agent, init);
}

async function plain(name, response) {
    check(`${name}: 404`, response.status === 404, response.status);
    check(`${name}: the assets' own answer`, (await response.text()) === "Not Found");
    check(`${name}: not dressed as a page`, !/^text\/html/.test(response.headers.get("Content-Type") || ""), response.headers.get("Content-Type"));
}

for (const path of ["/something", "/404", "/testing/nothing", "/builds/something", "/vencord-0000000-ait-0000000/renderer.js", "/install.txt"]) {
    for (const who of ["Chrome", "Firefox", "Safari"]) {
        const name = `${path} opened in ${who}`;
        const response = await open(path, agents[who], { headers: { "Accept": NAVIGATE } });
        const body = await response.text();
        check(`${name}: 404`, response.status === 404, response.status);
        check(`${name}: a page`, response.headers.get("Content-Type") === "text/html; charset=utf-8", response.headers.get("Content-Type"));
        check(`${name}: zolatau.com's own, asked once`, fetched.length === 1 && fetched[0].url === "https://zolatau.com/404"
            && /text\/html/.test(fetched[0].accept || ""), JSON.stringify(fetched));
        check(`${name}: whole`, body.includes("<title>Page not found</title>") && body.includes('data-page="lost"') && body.trimEnd().endsWith("</html>"));
        check(`${name}: its styles, fonts, script and icon from zolatau.com`,
            body.includes('<link rel="stylesheet" href="https://zolatau.com/assets/css/site.css">')
            && body.includes('<script src="https://zolatau.com/assets/js/site.js" defer>')
            && body.includes('href="https://zolatau.com/assets/fonts/dela-latin.woff2"')
            && body.includes('<link rel="icon" href="https://zolatau.com/assets/img/favicon.svg"'));
        check(`${name}: no path from the root left for this host`, !/\s(?:href|src)="\/(?!\/)/.test(body), body.match(/\s(?:href|src)="\/[^"]*"/)?.[0]);
        check(`${name}: links within the page kept`, body.includes('href="#main"') && body.includes('<use href="#i-arrow"/>')
            && body.includes('data-src="far-day"') && body.includes('href="https://zolatau.com/">Home page'));
        check(`${name}: kept by no cache`, /\bno-store\b/.test(response.headers.get("Cache-Control") || ""), response.headers.get("Cache-Control"));
    }
}

// Installers, the updater and scripts ask for no page, and read the plain 404.
for (const [who, accept] of [["curl", "*/*"], ["Windows PowerShell 5.1", null], ["PowerShell 7", null], ["wget", "*/*"], ["Python", "*/*"], ["empty", "application/json"]]) {
    const name = `/vencord-0000000-ait-0000000/renderer.js for ${who}`;
    const response = await open("/vencord-0000000-ait-0000000/renderer.js", agents[who], accept ? { headers: { "Accept": accept } } : {});
    await plain(name, response);
    check(`${name}: zolatau.com not asked`, fetched.length === 0);
}
{
    const response = await open("/something", agents.Chrome, { method: "HEAD", headers: { "Accept": NAVIGATE } });
    check("HEAD /something in Chrome: 404", response.status === 404, response.status);
    check("HEAD /something in Chrome: zolatau.com not asked", fetched.length === 0);
}
{
    const response = await open("/something", agents.Chrome, { method: "POST", body: "x", headers: { "Accept": NAVIGATE } });
    await plain("POST /something in Chrome", response);
}

// When zolatau.com cannot hand over its page, the plain 404 still goes out.
for (const [why, set] of [
    ["unreachable", () => { zolatau.fail = true; }],
    ["answering 502", () => { zolatau.status = 502; }],
    ["answering with no page", () => { zolatau.type = "text/plain"; }],
]) {
    set();
    const name = `/something in Chrome, zolatau.com ${why}`;
    const response = await open("/something", agents.Chrome, { headers: { "Accept": NAVIGATE } });
    await plain(name, response);
    check(`${name}: zolatau.com was asked`, fetched.length === 1);
    Object.assign(zolatau, { status: 200, type: "text/html; charset=utf-8", fail: false });
}
// Should zolatau.com one day answer /404 with a 404 status, its page is still the page.
{
    zolatau.status = 404;
    const response = await open("/something", agents.Chrome, { headers: { "Accept": NAVIGATE } });
    check("/something in Chrome, zolatau.com's /404 a 404 itself: still its page", response.status === 404
        && (await response.text()).includes('data-page="lost"'));
    zolatau.status = 200;
}

// What exists is never touched, and /install still sends a browser to the commands.
{
    const response = await open("/build.json", agents.Chrome, { headers: { "Accept": NAVIGATE } });
    check("/build.json opened in Chrome: the file", response.status === 200 && (await response.text()) === "{}");
    check("/build.json opened in Chrome: zolatau.com not asked", fetched.length === 0);
}
for (const path of ["/install", "/builds/install"]) {
    const response = await open(path, agents.Chrome, { headers: { "Accept": NAVIGATE } });
    check(`${path} opened in Chrome: 302 to the install page`, response.status === 302
        && response.headers.get("Location") === "https://zolatau.com/discord/#install", response.status);
    check(`${path} opened in Chrome: zolatau.com not asked`, fetched.length === 0);
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
