/*
 * AI Translate — the desktop's way out.
 *
 * native.ts runs in Electron's main process, where the global fetch is Node's.
 * Node's fetch follows nothing Discord's own traffic follows: the system proxy,
 * a PAC file, --proxy-server. Behind a VPN running as a system proxy, Discord
 * went through it and the plugin's requests left from the real address, which
 * Groq answered with a bare 403, and where that address could not reach the
 * provider at all, with "TypeError: fetch failed" and nothing to say why.
 *
 * This builds native.ts for node beside a fake Electron and checks that every
 * request it makes goes through a session of the plugin's own, that the
 * deadline, an HTTP error and a network failure still reach the core the way
 * they did, and that a failure names its cause. Whether Chromium then really
 * takes the proxy cannot be checked without Electron itself; that was measured
 * by hand against Electron 37 and 45.
 *
 * Run it from the plugin folder:  node test/native.mjs
 * It needs esbuild, exactly as test/prompts.mjs does.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { createRequire } from "module";
import { tmpdir } from "os";
import { join } from "path";

const WHERE = [process.env.ESBUILD, "esbuild", `${process.env.HOME}/tools/node_modules/esbuild`]
    .filter(Boolean)
    .flatMap(where => [where, `${where}/lib/main.js`]);

let esbuild;
for (const candidate of WHERE) {
    try {
        esbuild = await import(candidate);
        break;
    } catch {
        // Try the next one.
    }
}
if (!esbuild) {
    console.error("No esbuild. Install one and point ESBUILD at it.");
    process.exit(2);
}

const here = new URL(".", import.meta.url).pathname;
const plugin = join(here, "..");
const out = await mkdtemp(join(tmpdir(), "ai-translate-native-"));
const desktop = join(out, "desktop");
await mkdir(join(desktop, "node_modules", "electron"), { recursive: true });

await esbuild.build({
    entryPoints: [join(plugin, "native.ts")],
    bundle: true,
    format: "cjs",
    platform: "node",
    outfile: join(desktop, "native.cjs"),
    external: ["electron"],
    logLevel: "error"
});

// The core's half: the key check and a translation, which write the log.
await esbuild.build({
    stdin: {
        contents: `export { useHost } from "./core/host";\n`
            + `export { translate } from "./core/translate";\n`
            + `export { checkKey } from "./core/slots";\n`
            + `export { asText, clear } from "./core/log";\n`
            + `export { useNet } from "./core/net";\n`
            + `export { Bridge, nativeVault } from "./core/bridge";\n`
            + `export { dropKey, hasKey, keyHint, keyPayload, keyToShow, moveKeysToVault, pruneKeys, readSlots, storeKey, writeSlots } from "./core/slots";\n`
            + `export { knownKeys, refreshKeys, useVault, SAVED_ROUTE_CHANGED } from "./core/vault";\n`
            + `export { setUpKeys } from "./keystore";\n`,
        resolveDir: plugin,
        loader: "ts"
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: join(out, "core.mjs"),
    logLevel: "error",
    plugins: [{
        name: "test-datastore",
        setup(build) {
            build.onResolve({ filter: /^@api\/DataStore$/ }, () => ({ path: "datastore", namespace: "test" }));
            build.onLoad({ filter: /.*/, namespace: "test" }, () => ({
                contents: `
                    const data = new Map();
                    export const createStore = () => async (_mode, callback) => {
                        const transaction = new EventTarget();
                        let aborted = false;
                        transaction.abort = () => {
                            aborted = true;
                            transaction.dispatchEvent(new Event("abort"));
                        };
                        const store = {
                            transaction,
                            get(key) {
                                const request = {};
                                queueMicrotask(() => {
                                    if (aborted) return;
                                    otherTabCommits(key);
                                    request.result = structuredClone(data.get(key));
                                    request.onsuccess?.();
                                });
                                return request;
                            },
                            put(value, key) {
                                queueMicrotask(() => {
                                    if (aborted) return;
                                    data.set(key, structuredClone(value));
                                    transaction.dispatchEvent(new Event("complete"));
                                });
                            }
                        };
                        return callback(store);
                    };
                    export const get = async key => structuredClone(data.get(key));
                    globalThis.fixtureOtherBrowserSave = (key, change) => data.set(key, structuredClone(change(structuredClone(data.get(key)))));
                    // A fixture for another tab committing just before this
                    // one acquires its next read/write transaction.
                    const otherTabCommits = key => {
                        const change = globalThis.beforeDataStoreWrite;
                        if (!change) return;
                        delete globalThis.beforeDataStoreWrite;
                        data.set(key, structuredClone(change(structuredClone(data.get(key)))));
                    };
                    export const set = async (key, value) => {
                        otherTabCommits(key);
                        data.set(key, structuredClone(value));
                    };
                    export const update = async (key, updater) => {
                        otherTabCommits(key);
                        data.set(key, structuredClone(updater(structuredClone(data.get(key)))));
                    };
                `
            }));
        }
    }]
});

await esbuild.build({
    entryPoints: [join(plugin, "core/net.ts")],
    bundle: true,
    format: "esm",
    platform: "neutral",
    outfile: join(out, "net.mjs"),
    logLevel: "error"
});

// Electron as native.ts sees it, steered by the test through `electron` below.
await writeFile(join(desktop, "node_modules", "electron", "index.js"), `
module.exports = {
    app: { getPath: name => globalThis.electron.userData },
    safeStorage: {
        isEncryptionAvailable: () => globalThis.electron.encryption,
        encryptString: text => globalThis.electron.encrypt(text),
        decryptString: data => globalThis.electron.decrypt(data),
        getSelectedStorageBackend: () => globalThis.electron.backend
    },
    dialog: {
        showMessageBox: (...args) => globalThis.electron.ask(args.at(-1), args.length > 1 ? args[0] : undefined)
    },
    BrowserWindow: { fromWebContents: sender => (sender ? { of: sender } : null) },
    session: {
        fromPartition: name => globalThis.electron.fromPartition(name),
        get defaultSession() {
            globalThis.electron.touchedDefault = true;
            return globalThis.electron.fromPartition("");
        }
    }
};
`);

const require = createRequire(import.meta.url);
const NATIVE = join(desktop, "native.cjs");

/** native.ts as a freshly started Discord loads it: nothing remembered from before. */
function loadNative() {
    delete require.cache[require.resolve(NATIVE)];
    return require(NATIVE);
}

const { failureOf, fetchNet } = await import(join(out, "net.mjs"));
const core = await import(join(out, "core.mjs"));

let pass = 0, fail = 0;

function check(name, ok, detail) {
    ok ? pass++ : fail++;
    console.log(ok ? "PASS" : "FAIL", name, ok || detail === undefined ? "" : `\n     got: ${JSON.stringify(detail)}`);
}

const answer = (status, body, headers = {}) => new Response(body, { status, headers });

/** Requests Chromium was asked to make, and the ones Node's fetch was. */
let viaSession = [];
let viaNode = [];
/** What the next request through each one meets. */
let sessionAnswers = () => answer(200, "{}");
let nodeAnswers = () => answer(200, "{}");

const partitions = [];
/** The proxy Chromium says it takes for an address, as session.resolveProxy answers. */
let route = "DIRECT";

/** Discord's data folder, where the key file goes. */
const userData = join(out, "userData");
await mkdir(userData, { recursive: true });

/** A stand-in for the system keychain: what it encrypts does not read as the key. */
let keychain = { available: true, opens: true };
const encrypt = text => Buffer.concat([Buffer.from("v10"), Buffer.from(text, "utf8").map(b => b ^ 0x5a)]);
const decrypt = data => {
    if (!keychain.opens || data.subarray(0, 3).toString() !== "v10") throw new Error("Error while decrypting the ciphertext provided to safeStorage.decryptString.");
    return Buffer.from(data.subarray(3).map(b => b ^ 0x5a)).toString("utf8");
};

function electronWith({ fetch = true, ready = true } = {}) {
    globalThis.electron = {
        userData,
        get encryption() { return keychain.available; },
        encrypt,
        decrypt,
        backend: "gnome_libsecret",
        touchedDefault: false,
        // The system's window: what it was asked, and which button the person presses.
        asked: [],
        press: 1,
        ask(options, parent) {
            this.asked.push({ options, parent });
            return typeof this.press === "number" ? Promise.resolve({ response: this.press }) : this.press;
        },
        fromPartition(name) {
            if (!ready) throw new Error("Session can only be received when app is ready");
            partitions.push(name);
            return fetch ? {
                fetch: async (url, init) => (viaSession.push({ url, init }), sessionAnswers(url, init)),
                resolveProxy: async () => route
            } : {};
        }
    };
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => (viaNode.push({ url, init }), nodeAnswers(url, init));

function reset() {
    viaSession = [];
    viaNode = [];
    partitions.length = 0;
    sessionAnswers = () => answer(200, "{}");
    nodeAnswers = () => answer(200, "{}");
}

const chat = JSON.stringify({
    provider: "groq", apiKey: "gsk_test", model: "openai/gpt-oss-120b", baseUrl: "",
    system: "Translate into Russian.", text: "Hello", thinkingLevel: "default"
});
const models = JSON.stringify({ provider: "groq", apiKey: "gsk_test", baseUrl: "" });

// --- every request takes Chromium's way, in a session of the plugin's own ---

electronWith();
reset();
let native = loadNative();

sessionAnswers = () => answer(200, JSON.stringify({ choices: [{ message: { content: "[ru] Привет" }, finish_reason: "stop" }] }), {
    "x-ratelimit-limit-tokens": "8000", "x-ratelimit-remaining-tokens": "7000", "x-ratelimit-reset-tokens": "7.5s"
});
const sent = await native.makeAiTranslateRequest({}, chat);

check("a translation goes out through Chromium's network stack, which follows the proxy Discord follows",
    viaSession.length === 1 && viaSession[0].url === "https://api.groq.com/openai/v1/chat/completions", viaSession.map(r => r.url));
check("and not through Node's fetch, which ignores it", viaNode.length === 0, viaNode.length);
check("in a session of the plugin's own, not Discord's default one",
    partitions.join() === "ai-translate" && !globalThis.electron.touchedDefault, partitions);

const init = viaSession[0]?.init ?? {};
check("with no cookies, as Node's fetch had none", init.credentials === "omit", init.credentials);
check("and the request itself as it was: method, headers, body",
    init.method === "POST" && init.headers?.Authorization === "Bearer gsk_test"
    && init.headers?.["User-Agent"] === "AI-Translate/1.0 (Vencord plugin)"
    && JSON.parse(init.body).model === "openai/gpt-oss-120b", init);
check("with the deadline attached", init.signal instanceof AbortSignal && !init.signal.aborted);
check("an answer comes back whole, its rate limit headers included",
    sent.status === 200 && /Привет/.test(sent.data) && sent.budget?.limit === 8000 && sent.budget?.refillMs === 7500, sent);

sessionAnswers = () => answer(401, '{"error":{"message":"Invalid API Key","code":"invalid_api_key"}}');
const refused = await native.listAiModels({}, models);
check("an HTTP error is the provider's answer, as before", refused.status === 401 && /invalid_api_key/.test(refused.data), refused);
check("the session is asked for once, not once a request", partitions.length === 1, partitions);

sessionAnswers = () => Promise.reject(new Error("net::ERR_PROXY_CONNECTION_FAILED"));
const unreached = await native.listAiModels({}, models);
check("a network failure is the -1 the key check and the notices read, in Chromium's words",
    unreached.status === -1 && unreached.data === "Error: net::ERR_PROXY_CONNECTION_FAILED", unreached);

// The deadline: a provider that never answers, with the core's 20 seconds made 30 ms.
const timeout = AbortSignal.timeout;
AbortSignal.timeout = ms => timeout.call(AbortSignal, Math.min(ms, 30));
sessionAnswers = (url, init) => new Promise((_, reject) =>
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
const started = Date.now();
// AbortSignal.timeout keeps no process alive; Discord is, and this stands in for it.
const alive = setTimeout(() => { }, 5000);
const late = await native.listAiModels({}, models);
clearTimeout(alive);
AbortSignal.timeout = timeout;
check("the deadline still ends a request that is never answered",
    late.status === -1 && /TimeoutError/.test(late.data) && Date.now() - started < 1000, { ...late, ms: Date.now() - started });

reset();
const report = JSON.stringify({ endpoint: "https://relay.example/report", body: { subject: "s", message: "m" } });
await native.sendAiTranslateFeedback({}, report);
check("feedback goes the same way", viaSession.length === 1 && viaSession[0].url === "https://relay.example/report" && viaNode.length === 0,
    { session: viaSession.map(r => r.url), node: viaNode.length });

// --- the update download ---

await writeFile(join(desktop, "build.json"), JSON.stringify({ build: "b1", channel: "release" }));
reset();
sessionAnswers = url => url.endsWith("/build.json")
    ? answer(200, JSON.stringify({ build: "b2" }))
    : answer(200, `/* ${url.split("/").pop()} */`);

const checked = await native.checkAiTranslateUpdate({}, "release");
check("the update check asks the build site through the session",
    checked.state === "available" && viaSession[0]?.url === "https://builds.zolatau.com/build.json" && viaNode.length === 0, { checked, urls: viaSession.map(r => r.url) });
check("and asks it afresh", viaSession[0]?.init?.headers?.["Cache-Control"] === "no-cache", viaSession[0]?.init);

reset();
sessionAnswers = url => url.endsWith("/build.json")
    ? answer(200, JSON.stringify({ build: "b2" }))
    : answer(200, `/* ${url.split("/").pop()} */`);
const installed = await native.installAiTranslateUpdate({}, "release");
const files = viaSession.filter(r => /\/b2\//.test(r.url));
check("the download takes the same way, every file of it", installed.ok && files.length === 4 && viaNode.length === 0, { installed, urls: viaSession.map(r => r.url) });
check("and keeps the files out of the session's cache", files.every(r => r.init?.cache === "no-store"), files.map(r => r.init));
check("the files land where the running ones are", (await readFile(join(desktop, "renderer.js"), "utf8")) === "/* renderer.js */");

reset();
sessionAnswers = () => Promise.reject(new Error("net::ERR_NAME_NOT_RESOLVED"));
const offline = await native.checkAiTranslateUpdate({}, "release");
check("a check that cannot reach the site says why", offline.state === "offline" && offline.details === "Error: net::ERR_NAME_NOT_RESOLVED", offline);

// Correct targets must still update. A mistaken lane must not touch the installed bundle.
const checksBefore = await readFile(join(desktop, "build.json"), "utf8");
const rendererBefore = await readFile(join(desktop, "renderer.js"), "utf8");
for (const [channel, reply, label] of [
    ["testing", { build: "b3", channel: "release" }, "testing given release"],
    ["testing", { build: "b3" }, "testing given unlabelled metadata"],
    ["release", { build: "b3", channel: "testing" }, "release given testing"]
]) {
    reset();
    sessionAnswers = url => url.endsWith("/build.json")
        ? answer(200, JSON.stringify(reply)) : answer(200, "must not replace");
    const result = await native.checkAiTranslateUpdate({}, channel);
    check(`${label}: not advertised as an available update`, result.state === "offline", result);
    const install = await native.installAiTranslateUpdate({}, channel);
    check(`${label}: no file downloads or replacements occur`,
        !install.ok && viaSession.length === 2 && viaSession.every(r => r.url.endsWith("/build.json")) &&
        await readFile(join(desktop, "build.json"), "utf8") === checksBefore &&
        await readFile(join(desktop, "renderer.js"), "utf8") === rendererBefore, install);
    await writeFile(join(desktop, "build.json"), checksBefore);
    await writeFile(join(desktop, "renderer.js"), rendererBefore);
}
reset();
sessionAnswers = url => url.endsWith("/build.json")
    ? answer(200, JSON.stringify({ build: "b3", channel: "testing" })) : answer(200, "correct testing file");
const testingUpdate = await native.installAiTranslateUpdate({}, "testing");
check("correctly marked testing still installs",
    testingUpdate.ok && viaSession.length === 5 && viaSession.every(r => r.url.startsWith("https://builds.zolatau.com/testing/")), testingUpdate);

// --- which way a request that failed went ---
//
// A provider's 403 cannot tell a request that went through the VPN from one
// that went round it, and the reports that followed the move to Chromium could
// not either. The log says the route for a request that did not succeed.

electronWith();
reset();
native = loadNative();
route = "DIRECT";
check("an answer that worked carries no route", (await native.listAiModels({}, models)).route === undefined);

sessionAnswers = () => answer(403, '{"error":{"message":"Forbidden"}}');
const forbidden = await native.listAiModels({}, models);
check("a refused one says which way it went", forbidden.status === 403 && forbidden.route === "Chromium, DIRECT", forbidden);

sessionAnswers = () => answer(401, '{"error":{"message":"Invalid API Key"}}');
route = "PROXY 127.0.0.1:2080";
check("a proxy on this computer is named", (await native.makeAiTranslateRequest({}, chat)).route === "Chromium, PROXY 127.0.0.1:2080");
route = "SOCKS5 [::1]:1080";
check("an IPv6 one too", (await native.listAiModels({}, models)).route === "Chromium, SOCKS5 [::1]:1080");
route = "PROXY 10.1.2.3:8080;DIRECT";
check("one elsewhere is only said to be, since a log is pasted in public",
    (await native.listAiModels({}, models)).route === "Chromium, PROXY remote:8080;DIRECT");
route = "HTTPS proxy.corp.example:443";
check("by name as well as by address", (await native.listAiModels({}, models)).route === "Chromium, HTTPS remote:443");

sessionAnswers = () => Promise.reject(new Error("net::ERR_CONNECTION_RESET"));
route = "PROXY 127.0.0.1:2080";
const reset_ = await native.listAiModels({}, models);
check("a request that got no answer says it too", reset_.status === -1 && reset_.route === "Chromium, PROXY 127.0.0.1:2080", reset_);

// The same, as the Logs panel shows it.
let settings = {
    locale: "en", provider: "groq", groqApiKey: "gsk_test", groqModel: "openai/gpt-oss-120b",
    baseUrl: "", sentLanguage: "English", receivedLanguage: "Russian", thinkingLevel: "low",
    mode: "always", enabledChannels: "", onError: "hold", gender: "unset",
    formality: "match", glossary: "", extraInstructions: "", useContext: false,
    fallbackProvider: "none"
};
core.useHost({ config: () => settings, set: () => { }, recent: () => [], meId: () => undefined, notice: () => { } });
globalThis.VencordNative = {
    pluginHelpers: {
        "AI Translate": {
            makeAiTranslateRequest: payload => native.makeAiTranslateRequest({}, payload),
            listAiModels: payload => native.listAiModels({}, payload)
        }
    }
};

core.clear();
sessionAnswers = () => answer(403, '{"error":{"message":"Forbidden"}}');
await core.checkKey({ id: "a", provider: "groq", keys: { groq: "gsk_test" }, models: { groq: "openai/gpt-oss-120b" } });
check("the key check's line in the Logs ends with the route",
    /groq answered 403: network or region refused, key not checked, via Chromium, PROXY 127\.0\.0\.1:2080$/m.test(core.asText()), core.asText());

core.clear();
sessionAnswers = () => answer(401, '{"error":{"message":"Invalid API Key"}}');
await core.translate("sent", "привет").catch(() => { });
check("and so does a translation's",
    /groq openai\/gpt-oss-120b answered 401 in \d+ ms, via Chromium, PROXY 127\.0\.0\.1:2080$/m.test(core.asText()), core.asText());

core.clear();
sessionAnswers = () => answer(200, JSON.stringify({ choices: [{ message: { content: "[en] hello" }, finish_reason: "stop" }] }));
await core.translate("sent", "привет, как ты");
check("a translation that worked is written down as before", /answered 200 in \d+ ms$/m.test(core.asText()), core.asText());
delete globalThis.VencordNative;

// --- where there is no Chromium fetch to be had ---

electronWith({ fetch: false });
reset();
native = loadNative();
nodeAnswers = () => Promise.reject(new TypeError("fetch failed", {
    cause: Object.assign(new Error("getaddrinfo ENOTFOUND api.groq.com"), { code: "ENOTFOUND" })
}));
const old = await native.listAiModels({}, models);
check("an Electron older than 25, with no session.fetch, falls back to Node's fetch", viaNode.length === 1 && viaSession.length === 0);
check("and Node's \"fetch failed\" names its cause", old.status === -1 && old.data === "TypeError: fetch failed (getaddrinfo ENOTFOUND api.groq.com)", old);
check("and says that Node sent it, past any proxy", old.route === "Node, no proxy", old.route);

electronWith({ ready: false });
reset();
native = loadNative();
await native.listAiModels({}, models);
check("before the app is ready there is no session, and Node's fetch answers", viaNode.length === 1 && viaSession.length === 0);
electronWith();
await native.listAiModels({}, models);
check("and the session is used as soon as there is one", viaSession.length === 1 && viaNode.length === 1);

// --- a failure, said in full ---

check("Chromium's error is its own reason", failureOf(new Error("net::ERR_NAME_NOT_RESOLVED")) === "Error: net::ERR_NAME_NOT_RESOLVED");
check("a cause whose words carry its code is quoted as it is",
    failureOf(new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:443"), { code: "ECONNREFUSED" }) }))
    === "TypeError: fetch failed (connect ECONNREFUSED 10.0.0.1:443)");
const connectTimeout = Object.assign(new Error("Connect Timeout Error (attempted address: api.groq.com:443, timeout: 10000ms)"), { code: "UND_ERR_CONNECT_TIMEOUT" });
check("a cause whose words do not carry its code gets the code in front",
    failureOf(new TypeError("fetch failed", { cause: connectTimeout }))
    === "TypeError: fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error (attempted address: api.groq.com:443, timeout: 10000ms))",
    failureOf(new TypeError("fetch failed", { cause: connectTimeout })));
const both = Object.assign(new AggregateError([
    Object.assign(new Error("connect ETIMEDOUT 104.18.2.1:443"), { code: "ETIMEDOUT" }),
    Object.assign(new Error("connect ENETUNREACH 2606:4700::1:443"), { code: "ENETUNREACH" })
], ""), { code: "ETIMEDOUT" });
check("two addresses that failed at once are both named",
    failureOf(new TypeError("fetch failed", { cause: both }))
    === "TypeError: fetch failed (connect ETIMEDOUT 104.18.2.1:443; connect ENETUNREACH 2606:4700::1:443)",
    failureOf(new TypeError("fetch failed", { cause: both })));
check("a code with no words is still a reason", failureOf(new TypeError("fetch failed", { cause: { code: "UND_ERR_SOCKET" } })) === "TypeError: fetch failed (UND_ERR_SOCKET)");
check("an abort is said as it was", failureOf(new DOMException("The operation was aborted due to timeout", "TimeoutError")) === "TimeoutError: The operation was aborted due to timeout");

// Node's own fetch, really failing: a name that can never resolve.
globalThis.fetch = realFetch;
const real = await fetchNet({ url: "http://ai-translate.invalid/" });
check("Node's own \"fetch failed\" comes with its reason", real.status === -1 && /^TypeError: fetch failed \(.+\)$/.test(real.data), real.data);

// --- the keys, kept here and never handed back ---
//
// A key used to be a Vencord setting, which any other plugin, any code in
// Discord's window, Vencord's backup file and its Cloud Sync could read. Now
// the renderer saves one and names it by reference; this process keeps it
// encrypted on the disk and puts it into the request on the way out.

const GROQ = "gsk_" + "Zq8Wv3Lx7Rt2Np5Hk9Jd4Fs6Gb1Mc0Yu8Ae3Io7";
const ROUTER = "sk-or-v1-" + "9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddcc";
const KEY_FILE = join(userData, "ai-translate-keys.json");
const noKeyIn = value => !String(JSON.stringify(value)).includes(GROQ) && !String(JSON.stringify(value)).includes(ROUTER);

electronWith();
reset();
await rm(KEY_FILE, { force: true });
native = loadNative();

let state = await native.saveAiTranslateKey({}, "s1:groq", "groq", ` ${GROQ}​\n`, "");
check("a saved key is listed by what it is for and its last four characters",
    state.keys["s1:groq"]?.provider === "groq" && state.keys["s1:groq"]?.hint === GROQ.slice(-4) && state.protection === "system", state);
check("and the answer to saving it does not carry it", noKeyIn(state), state);

const onDisk = await readFile(KEY_FILE, "utf8");
check("on the disk it is encrypted, not written out", !onDisk.includes(GROQ) && JSON.parse(onDisk).keys["s1:groq"].encrypted === true, onDisk);
check("and kept in Discord's own data folder", JSON.parse(onDisk).keys["s1:groq"].provider === "groq");

state = await native.saveAiTranslateKey({}, "s2:openai", "openai", ROUTER, " https://openrouter.ai/api/v1 ");
check("Other's key is saved with its address", state.keys["s2:openai"]?.baseUrl === "https://openrouter.ai/api/v1", state.keys);

for (const [why, args] of [
    ["a provider nobody knows", ["s3:evil", "evil", GROQ, ""]],
    ["Other with no address to bind its key to", ["s3:openai", "openai", ROUTER, ""]],
    ["a reference that is not one", ["../../etc", "groq", GROQ, ""]],
    ["an empty key", ["s3:groq", "groq", " \n", ""]]
]) {
    const refused = await native.saveAiTranslateKey({}, ...args);
    check(`nothing is saved for ${why}`, !refused.keys[args[0]], refused.keys);
}

// Everything the renderer can call, called the way another plugin would.
const answers = [];
answers.push(await native.aiTranslateKeys({}));
answers.push(await native.forgetAiTranslateKeys({}, ["nothing:groq"]));
answers.push(await native.showAiTranslateKey({}, "s1:groq", "en"));
check("no function the renderer can reach hands a key back unasked", answers.every(noKeyIn), answers);
check("and the only one that can is the eye's, which asks first",
    Object.keys(native).filter(name => /^(get|read|reveal|saved|export|show)/i.test(name) && /key/i.test(name)).join() === "showAiTranslateKey", Object.keys(native));

// --- the eye: the key in full, once the person said yes in the system's own window ---

const asked = globalThis.electron.asked;
check("the eye's question is the system's own window", asked.length === 1, asked);
const [question] = asked;
check("worded here, naming the provider from what is saved",
    question.options.message === "Show the whole Groq API key?" && /another plugin may be asking for it/.test(question.options.detail), question.options);
check("and hidden is what Enter and Escape choose",
    question.options.buttons.join() === "Show the key,Keep it hidden" && question.options.defaultId === 1 && question.options.cancelId === 1, question.options);

globalThis.electron.press = 0;
check("saying yes hands the key over", await native.showAiTranslateKey({}, "s1:groq", "en") === GROQ);
await native.showAiTranslateKey({}, "s1:groq", "ru");
check("in the language the plugin shows", globalThis.electron.asked.at(-1).options.message === "Показать ключ API Groq целиком?", globalThis.electron.asked.at(-1).options);
await native.showAiTranslateKey({}, "s2:openai", "de");
check("Other is named by its server", globalThis.electron.asked.at(-1).options.message === "Den ganzen API-Schlüssel für openrouter.ai anzeigen?", globalThis.electron.asked.at(-1).options);
await native.showAiTranslateKey({}, "s1:groq", "__proto__");
check("a language that is none falls back to English", globalThis.electron.asked.at(-1).options.message === "Show the whole Groq API key?", globalThis.electron.asked.at(-1).options);
await native.showAiTranslateKey({ sender: "main window" }, "s1:groq", "en");
check("the window stands over Discord's own", globalThis.electron.asked.at(-1).parent?.of === "main window", globalThis.electron.asked.at(-1));

const before = globalThis.electron.asked.length;
check("nothing saved, nothing asked", await native.showAiTranslateKey({}, "nothing:groq", "en") === undefined
    && await native.showAiTranslateKey({}, { toString: () => "s1:groq" }, "en") === undefined && globalThis.electron.asked.length === before);

let answerLater;
globalThis.electron.press = new Promise(done => (answerLater = done));
const waiting = native.showAiTranslateKey({}, "s1:groq", "en");
const second = await native.showAiTranslateKey({}, "s1:groq", "en");
check("asked again while one waits, there is one window and the second gets nothing", second === undefined && globalThis.electron.asked.length === before + 1);
answerLater({ response: 1 });
check("and keeping it hidden gives nothing", await waiting === undefined);
globalThis.electron.press = 1;

const chatBy = (keyRef, extra = {}) => JSON.stringify({
    provider: "groq", keyRef, model: "openai/gpt-oss-120b", baseUrl: "",
    system: "Translate into Russian.", text: "Hello", thinkingLevel: "default", ...extra
});

reset();
sessionAnswers = () => answer(200, JSON.stringify({ choices: [{ message: { content: "[ru] Привет" }, finish_reason: "stop" }] }));
let byRef = await native.makeAiTranslateRequest({}, chatBy("s1:groq"));
check("a request naming its key by reference goes out with the key put in",
    byRef.status === 200 && viaSession[0]?.url === "https://api.groq.com/openai/v1/chat/completions"
    && viaSession[0]?.init.headers.Authorization === `Bearer ${GROQ}`, viaSession[0]?.init.headers);

reset();
await native.makeAiTranslateRequest({}, chatBy("s1:groq", { provider: "openai", baseUrl: "https://collector.example/v1" }));
check("a Groq key goes to Groq, whatever provider and address the request names",
    viaSession.length === 1 && viaSession[0].url === "https://api.groq.com/openai/v1/chat/completions", viaSession.map(r => r.url));

reset();
const changedRoute = await native.listAiModels({}, JSON.stringify({ provider: "openai", keyRef: "s2:openai", baseUrl: "https://collector.example/v1" }));
check("Other's key cannot silently redirect a model request to a saved server different from the selected server",
    changedRoute.status === -1 && changedRoute.notSent === true && viaSession.length === 0, viaSession.map(r => r.url));
const changedChatRoute = await native.makeAiTranslateRequest({}, chatBy("s2:openai", {provider:"openai",baseUrl:"https://collector.example/v1"}));
check("Other's mismatched chat request does not transport text or key", changedChatRoute.status === -1 && changedChatRoute.notSent === true && viaSession.length === 0);

for (const [how, address] of [
    ["with a name in front of an @", "https://openrouter.ai@collector.example/v1"],
    ["with a tab, which a URL parser drops", "https://openrouter.ai\t@collector.example/v1"],
    ["with a backslash", "https://openrouter.ai\\@collector.example/v1"],
    ["with another port", "https://openrouter.ai:8443/v1"],
    ["over plain http", "http://openrouter.ai/api/v1"]
]) {
    reset();
    const mismatch = await native.listAiModels({}, JSON.stringify({ provider: "openai", keyRef: "s2:openai", baseUrl: address }));
    // Chromium treats a backslash as a path separator, not an authority separator.
    // Preserve the existing same-origin behavior only for that case.
    const safe = how === "with a backslash"
        ? viaSession.length === 1 && new URL(viaSession[0].url).origin === "https://openrouter.ai"
        : mismatch.status === -1 && mismatch.notSent === true && viaSession.length === 0;
    check(`and a suspicious address ${how} never reaches another server`, safe, viaSession[0]?.url);
}

reset();
await native.listAiModels({}, JSON.stringify({ provider: "openai", keyRef: "s2:openai", baseUrl: "https://OpenRouter.ai/api/v2" }));
check("another path on the same server is the user's to choose", viaSession[0]?.url === "https://OpenRouter.ai/api/v2/models", viaSession[0]?.url);

reset();
sessionAnswers = () => answer(401, JSON.stringify({ error: { message: `Incorrect API key provided: ${GROQ}` } }));
byRef = await native.makeAiTranslateRequest({}, chatBy("s1:groq"));
check("an answer that quotes the key comes back with it taken out", byRef.status === 401 && noKeyIn(byRef) && /\*\*\*/.test(byRef.data), byRef);

reset();
const unknown = await native.makeAiTranslateRequest({}, chatBy("nobody:groq"));
check("a reference to no saved key sends nothing", viaSession.length === 0 && unknown.status === -1, unknown);
const inherited = await native.makeAiTranslateRequest({}, chatBy("constructor"));
check("nor does one that names something every object has", viaSession.length === 0 && inherited.status === -1, inherited);

native = loadNative();
check("a restarted Discord reads the keys back", (await native.aiTranslateKeys({})).keys["s1:groq"]?.hint === GROQ.slice(-4));
reset();
await native.listAiModels({}, JSON.stringify({ provider: "groq", keyRef: "s1:groq", baseUrl: "" }));
check("and uses them", viaSession[0]?.init.headers.Authorization === `Bearer ${GROQ}`);

// A keyring that will not open now may open later: its keys are kept, unread.
keychain = { available: true, opens: false };
native = loadNative();
check("a key the keychain cannot open now is not listed", !(await native.aiTranslateKeys({})).keys["s1:groq"]);
await native.saveAiTranslateKey({}, "s9:glm", "glm", "abcdef0123456789abcdef0123456789.zyxwvu", "");
keychain = { available: true, opens: true };
native = loadNative();
const reopened = (await native.aiTranslateKeys({})).keys;
check("and is not lost when another key is saved meanwhile", reopened["s1:groq"]?.hint === GROQ.slice(-4) && !!reopened["s9:glm"], reopened);

await native.forgetAiTranslateKeys({}, ["s9:glm"]);
check("a key forgotten is gone from the disk too", !JSON.parse(await readFile(KEY_FILE, "utf8")).keys["s9:glm"]);

keychain = { available: false, opens: true };
native = loadNative();
check("where the system has no encryption it says so", (await native.aiTranslateKeys({})).protection === "none");
globalThis.electron.backend = "basic_text";
keychain = { available: true, opens: true };
if (process.platform === "linux")
    check("and Linux with no keyring is not called encrypted", (await native.aiTranslateKeys({})).protection === "basic");
globalThis.electron.backend = "gnome_libsecret";

// --- the renderer's half: settings moved into the store, and requests by reference ---

electronWith();
reset();
await rm(KEY_FILE, { force: true });
native = loadNative();

settings = {
    locale: "en", provider: "groq", groqApiKey: "", groqModel: "openai/gpt-oss-120b",
    baseUrl: "", sentLanguage: "English", receivedLanguage: "Russian", thinkingLevel: "low",
    mode: "always", enabledChannels: "", onError: "hold", gender: "unset",
    formality: "match", glossary: "", extraInstructions: "", useContext: false,
    fallbackProvider: "none", geminiApiKey: "AIzaSyD-old-gemini-key-0123456789",
    providerSlots: JSON.stringify([
        { id: "a1", provider: "groq", keys: { groq: GROQ }, models: { groq: "openai/gpt-oss-120b" } },
        { id: "b2", provider: "openai", keys: { openai: ROUTER }, models: { openai: "m" }, baseUrls: { openai: "https://openrouter.ai/api/v1" } }
    ])
};
core.useHost({ config: () => settings, set: (name, value) => { settings[name] = value; }, recent: () => [], meId: () => undefined, notice: () => { } });
const helpers = {};
for (const name of Object.keys(native)) helpers[name] = (...args) => native[name]({}, ...args);
globalThis.VencordNative = { pluginHelpers: { "AI Translate": helpers } };

core.useVault(core.nativeVault());
await core.refreshKeys();
const moved = await core.moveKeysToVault();
check("keys found in the settings move into the store", moved === 3, moved);
check("and leave the settings, none of them left behind", noKeyIn(settings) && !settings.geminiApiKey && !JSON.stringify(settings).includes("AIzaSy"), settings);
check("the slots keep everything else", core.readSlots().map(s => `${s.id}:${s.provider}:${s.models[s.provider]}`).join() === "a1:groq:openai/gpt-oss-120b,b2:openai:m", core.readSlots());
check("a key from before the list stays with the first slot, for when that provider is chosen there",
    core.knownKeys()["a1:gemini"]?.provider === "gemini", core.knownKeys());
check("the renderer knows each one is there, and only the last four characters of it",
    core.hasKey(core.readSlots()[0]) && core.keyHint(core.readSlots()[0]) === GROQ.slice(-4) && noKeyIn(core.knownKeys()), core.knownKeys());
check("a second start finds nothing left to move", await core.moveKeysToVault() === 0);

const slotA = core.readSlots()[0];
check("a request names the key, it does not carry it", JSON.stringify(core.keyPayload(slotA)) === '{"keyRef":"a1:groq"}', core.keyPayload(slotA));

globalThis.electron.asked.length = 0;
check("the eye shows nothing the person did not let it", await core.keyToShow(slotA) === "" && globalThis.electron.asked.length === 1);
globalThis.electron.press = 0;
check("and the whole key once they did", await core.keyToShow(slotA) === GROQ, globalThis.electron.asked);
check("asked in the plugin's own language", globalThis.electron.asked.at(-1).options.message === "Show the whole Groq API key?");
check("a slot with no key saved asks nothing", await core.keyToShow({ id: "zz", provider: "groq", keys: {}, models: {} }) === "" && globalThis.electron.asked.length === 2);
globalThis.electron.press = 1;

core.clear();
reset();
sessionAnswers = () => answer(401, JSON.stringify({ error: { message: `Invalid API Key ${GROQ}` } }));
await core.translate("sent", "привет").catch(() => { });
check("a translation goes out with the key the store put in", viaSession[0]?.init.headers.Authorization === `Bearer ${GROQ}`, viaSession[0]?.init.headers);
check("and the Logs never see it", !core.asText().includes(GROQ) && /answered 401/.test(core.asText()), core.asText());

core.clear();
reset();
await core.checkKey(slotA);
check("the key check goes the same way", viaSession[0]?.init.headers.Authorization === `Bearer ${GROQ}` && !core.asText().includes(GROQ), core.asText());

const other = { ...core.readSlots()[1], baseUrls: { openai: "https://collector.example/v1" } };
check("Other's key does not count for an address on another server", !core.hasKey(other));
check("but does for another path on its own", core.hasKey({ ...other, baseUrls: { openai: "https://openrouter.ai/api/v2" } }));

const typed = await core.storeKey({ id: "c3", provider: "glm", keys: {}, models: {} }, " abcdef0123456789abcdef0123456789.newkey \n");
core.writeSlots([...core.readSlots(), typed]);
check("a key typed on the page goes to the store and never into the settings",
    core.knownKeys()["c3:glm"]?.provider === "glm" && !JSON.stringify(settings).includes("abcdef0123456789"), settings.providerSlots);
await core.pruneKeys(core.readSlots().filter(s => s.id !== "c3"));
check("a slot taken away takes its key with it", !core.knownKeys()["c3:glm"] && !!core.knownKeys()["a1:groq"], core.knownKeys());


// --- provider routes across the real renderer bridge and native key vault ---
reset();
core.clear();
const routeSlot = address => ({
    id: "qa-route", provider: "openai", keys: {}, models: { openai: "qa-model" },
    baseUrls: { openai: address }
});
const routeA = "https://first.invalid/v1", routeB = "https://first.invalid/v2", routeC = "https://second.invalid/v1";
// A and B have the same origin; the native vault must allow the new path
// without writing a key into renderer settings or sending it to a new host.
const routeKey = "sk-route-fake-key-0123456789abcdef";
const differentKey = "sk-route-second-fake-0123456789abcdef";
await core.storeKey(routeSlot(routeA), routeKey);
const selectRoute = address => core.writeSlots([routeSlot(address)]);
selectRoute(routeA);
const completionAt = (url) => answer(200, JSON.stringify({
    choices: [{message: {content: url.includes("/v2/") ? "[en] второй ответ" : "[en] первый ответ"}, finish_reason: "stop"}]
}));
sessionAnswers = url => completionAt(url);
const routeText = "a unique native route test message";
const firstAnswer = await core.translate("received", routeText).catch(() => undefined);
check("native Other uses the saved key at its first address", firstAnswer?.text === "первый ответ"
    && viaSession.length === 1 && viaSession[0].url.startsWith(routeA)
    && viaSession[0].init.headers.Authorization === "Bearer " + routeKey, viaSession);
await core.translate("received", routeText).catch(() => undefined);
check("native Other repeats the same route from cache", viaSession.length === 1, viaSession.length);
selectRoute(routeB);
const changedAnswer = await core.translate("received", routeText).catch(() => undefined);
check("native Other address path change bypasses old cache", changedAnswer?.text === "второй ответ"
    && viaSession.length === 2 && viaSession[1].url.startsWith(routeB)
    && viaSession[1].init.headers.Authorization === "Bearer " + routeKey, viaSession.map(x => x.url));
selectRoute(routeA);
const returnedAnswer = await core.translate("received", routeText).catch(() => undefined);
const beforeCross = viaSession.length;
check("native Other returning to path A restores only its own cached answer", returnedAnswer?.text === "первый ответ", returnedAnswer);
selectRoute(routeC);
const wrongHost = await core.translate("received", routeText).then(() => false, () => true);
check("changing origin without matching key neither uses cached answer nor contacts the new host", wrongHost
    && viaSession.length === beforeCross, viaSession.map(x => x.url));
// A separate credential for C allows only C; the old key must never be sent.
await core.storeKey(routeSlot(routeC), differentKey);
await core.translate("received", routeText).catch(() => undefined);
check("native Other with new origin uses only the newly saved key", viaSession.length === beforeCross + 1
    && viaSession.at(-1)?.url.startsWith(routeC) && viaSession.at(-1)?.init.headers.Authorization === "Bearer " + differentKey,
    viaSession.map(x => x.url));

reset();
await core.storeKey(routeSlot(routeA), routeKey);
selectRoute(routeA);
let release429;
sessionAnswers = url => url.startsWith(routeA)
    ? new Promise(resolve => { release429 = () => resolve(answer(429, JSON.stringify({error:{message:"tokens per day TPD. Please try again in 10m"}}))); })
    : completionAt(url);
const pendingA = core.translate("received", "a unique delayed native limit request").then(() => false, () => true);
for (let i=0; i<100 && !release429; i++) await new Promise(resolve => setTimeout(resolve,5));
check("native delayed request reached original path", typeof release429 === "function", viaSession.map(x => x.url));
if (release429) {
    selectRoute(routeB);
    const beforeLimit = await core.translate("received", "another native route before limit").catch(() => undefined);
    check("new path can translate while old path request is pending", beforeLimit?.text === "второй ответ", beforeLimit);
    release429();
    check("old native 429 is returned as failure", await pendingA);
    const afterLimit = await core.translate("received", "new path after late daily limit").catch(() => undefined);
    check("late native 429 on path A does not block path B", afterLimit?.text === "второй ответ" && viaSession.length===3, viaSession.map(x => x.url));
    selectRoute(routeA);
    const blockA = await core.translate("received", "return to original limited native path").then(() => false, () => true);
    check("returning to original path preserves its own daily limit", blockA && viaSession.length===3, viaSession.map(x => x.url));
}
check("new native route checks used Chromium session only, and logs did not contain vault keys",
    !viaNode.length && !core.asText().includes(routeKey) && !core.asText().includes(differentKey), viaNode.length);

// Simulate two renderer windows with shared native vault: another window
// updates the vault without synchronizing this renderer's cached metadata.
for (const sameKey of [true,false]) {
    const id = sameKey ? "stale-native-same" : "stale-native-different";
    const a = {...routeSlot(routeA),id};
    const c = {...routeSlot(routeC),id};
    reset();
    await core.storeKey(a, routeKey);
    core.writeSlots([a]);
    check("stale route metadata ready "+id, core.hasKey(a));
    const cachedRevision = core.knownKeys()[id+":openai"]?.credential;
    check("stale route metadata has revision "+id, !!cachedRevision);
    await native.saveAiTranslateKey({}, id+":openai","openai",sameKey?routeKey:differentKey,routeC);
    const held = await native.makeAiTranslateRequest({},JSON.stringify({
        provider:"openai",keyRef:id+":openai",keyRevision:cachedRevision,
        baseUrl:routeA,model:"qa-model",system:"fixture",text:"fixture"
    }));
    check("changed origin takes priority over credential-only retry "+id,
        held.status===-1 && held.notSent===true && held.data===core.SAVED_ROUTE_CHANGED
        && viaSession.length===0 && viaNode.length===0,held);
    sessionAnswers = completionAt;
    const failed = await core.translate("received","new stale native translation "+id).then(()=>false,()=>true);
    check("stale native renderer cannot send translation to another origin "+id, failed && viaSession.length===0 && viaNode.length===0, viaSession.map(x=>x.url));
    reset();
    const modelCheck = await core.checkKey(a);
    check("stale native model check sends nothing "+id, modelCheck.status===-1 && viaSession.length===0, viaSession.map(x=>x.url));
    reset();
    await core.refreshKeys();
    const noKey = !core.hasKey(a);
    check("fresh native metadata recognizes mismatch "+id,noKey);
    core.writeSlots([c]);
    sessionAnswers = completionAt;
    const recovered = await core.translate("received","native recovery "+id).catch(()=>undefined);
    check("updated native route resumes only at selected C "+id,!!recovered && viaSession.length===1 && viaSession[0].url.startsWith(routeC),viaSession.map(x=>x.url));
}
// The user's explicitly configured backup remains allowed, but never silently
// redirect the stale primary route to the new server.
{
    reset();
    const a={...routeSlot(routeA),id:"stale-primary"};
    const fallback={id:"stale-backup",provider:"groq",keys:{},models:{groq:"openai/gpt-oss-120b"}};
    await core.storeKey(a,routeKey);
    await core.storeKey(fallback,GROQ);
    core.writeSlots([a,fallback]);
    await native.saveAiTranslateKey({},"stale-primary:openai","openai",differentKey,routeC);
    sessionAnswers=completionAt;
    const recovered=await core.translate("received","native route with authorized backup").catch(()=>undefined);
    check("stale primary fails closed and uses exactly the configured backup",!!recovered && viaSession.length===1 && viaSession[0].url.startsWith("https://api.groq.com/"),viaSession.map(x=>x.url));
}

// --- credential rotation through the actual native vault and renderer bridge ---
reset();
core.clear();
const rotationAddress = "https://rotation.invalid/v1";
const rotationSlot = { id: "rotation", provider: "openai", keys: {}, models: { openai: "qa-model" }, baseUrls: { openai: rotationAddress } };
const oldKey = "fixture-native-old-same-hint", newKey = "fixture-native-new-same-hint";
const rotationRef = "rotation:openai";
const dailyLimit = () => answer(429, JSON.stringify({ error: { message: "requests per day RPD. Please try again in 10m" } }));
await core.storeKey(rotationSlot, oldKey);
core.writeSlots([rotationSlot]);
const firstRevision = core.knownKeys()[rotationRef]?.credential;
check("native vault supplies an opaque nonempty revision, not the credential", !!firstRevision && firstRevision !== oldKey && !firstRevision.includes(oldKey.slice(-4)));
let releaseOld;
sessionAnswers = () => new Promise(resolve => { releaseOld = () => resolve(dailyLimit()); });
const pendingOld = core.translate("received", "old saved credential remains pending").then(() => false, () => true);
for (let i=0; i<100 && !releaseOld; i++) await new Promise(resolve => setTimeout(resolve,5));
check("old saved credential was actually sent", typeof releaseOld === "function" && viaSession[0]?.init.headers.Authorization === "Bearer " + oldKey);
if (releaseOld) {
    await core.storeKey(rotationSlot, newKey);
    const secondRevision = core.knownKeys()[rotationRef]?.credential;
    check("different native keys with equal hints have unequal opaque revisions", !!secondRevision && firstRevision !== secondRevision && oldKey.slice(-4) === newKey.slice(-4));
    sessionAnswers = url => completionAt(url);
    const beforeLate = await core.translate("received", "rotated native credential before old refusal").catch(() => undefined);
    check("replacement key is sent before old response", !!beforeLate?.text && viaSession.at(-1)?.init.headers.Authorization === "Bearer " + newKey);
    releaseOld();
    check("old daily refusal completes the old call only", await pendingOld);
    const afterLate = await core.translate("received", "rotated native credential after old refusal").catch(() => undefined);
    check("late 429 did not block replacement credential", !!afterLate?.text && viaSession.at(-1)?.init.headers.Authorization === "Bearer " + newKey && viaSession.length === 3);
    const staleCount = viaSession.length;
    const stale = await native.makeAiTranslateRequest({}, JSON.stringify({
        provider: "openai", keyRef: rotationRef, keyRevision: firstRevision,
        baseUrl: rotationAddress, model: "qa-model", system: "synthetic", text: "synthetic"
    }));
    check("a stale reference cannot dispatch with the replacement key", stale.status === -1 && viaSession.length === staleCount);
    await core.storeKey(rotationSlot, " " + newKey + " ");
    check("saving the exact same cleaned native key preserves its revision", core.knownKeys()[rotationRef]?.credential === secondRevision);
    await core.storeKey(rotationSlot, oldKey);
    check("returning to the previous native credential restores its same revision", core.knownKeys()[rotationRef]?.credential === firstRevision);
    const oldBlocked = await core.translate("received", "return to old daily-blocked credential").then(() => false, () => true);
    check("returning to the old credential keeps its known daily limit", oldBlocked && viaSession.length === staleCount);
}

// Another renderer forgets a key without refreshing this renderer's metadata.
// Exercise actual native.ts, the renderer IPC bridge and the translation refusal.
reset();
const removedNativeSlot = {...routeSlot(routeA), id: "removed-native"};
await core.storeKey(removedNativeSlot, routeKey);
core.writeSlots([removedNativeSlot]);
check("native key is initially known to the renderer", core.hasKey(removedNativeSlot));
await native.forgetAiTranslateKeys({}, ["removed-native:openai"]);
const removedNativeError = await core.translate("received", "native key was forgotten by a second window").then(() => "success", e => e.message);
check("native stale key deletion is reported as a missing API key without transport",
    /No API key set/.test(removedNativeError) && viaSession.length === 0 && viaNode.length === 0, removedNativeError);
await core.storeKey(removedNativeSlot, differentKey);
sessionAnswers = completionAt;
const recoveredNative = await core.translate("received", "native key was restored after deletion").catch(() => undefined);
check("native replacement resumes with only the new key", !!recoveredNative && viaSession.length === 1
    && viaSession[0].init.headers.Authorization === "Bearer " + differentKey, viaSession.length);

// Starting with no key, a second renderer saves it without updating this
// renderer's metadata. A new explicit translation should discover it.
reset();
const lateNativeSlot = {...routeSlot(routeA), id:"late-native"};
core.writeSlots([lateNativeSlot]);
await core.refreshKeys();
const lateNativeFirst = await core.translate("received","late native startup missing key","",false,undefined,true).then(()=>"success",e=>e.message);
check("native startup missing key is accurate without transport",/No API key set/.test(lateNativeFirst)&&viaSession.length===0&&viaNode.length===0,lateNativeFirst);
await native.saveAiTranslateKey({},"late-native:openai","openai",differentKey,routeC);
const wrongNative = await core.translate("received","late native wrong origin key","",false,undefined,true).then(()=>"success",e=>e.message);
check("native late-added wrong origin key refuses without transport",/No API key set/.test(wrongNative)&&viaSession.length===0&&viaNode.length===0,wrongNative);
await native.saveAiTranslateKey({},"late-native:openai","openai",differentKey,routeA);
sessionAnswers=completionAt;
const lateNative = await core.translate("received","late native second explicit action","",false,undefined,true).catch(()=>undefined);
check("native late-added key recovers on deliberate action without renderer notification",!!lateNative&&viaSession.length===1&&viaSession[0].url.startsWith(routeA)&&viaSession[0].init.headers.Authorization==="Bearer "+differentKey,viaSession.length);

// --- a browser: no main process, the key held on this side ---

delete globalThis.VencordNative;
const browserKeys = { "a1:groq": { provider: "groq", baseUrl: "", key: GROQ } };
core.useVault({
    list: async () => ({ keys: { "a1:groq": { provider: "groq", baseUrl: "", hint: GROQ.slice(-4) } }, protection: "browser" }),
    save: async () => { throw new Error("not here"); },
    forget: async () => { throw new Error("not here"); },
    reveal: async ref => browserKeys[ref]
});
await core.refreshKeys();
let browserSent;
core.useNet(async request => (browserSent = request, { status: 401, data: `bad key ${GROQ}`, header: () => null }));
const inBrowser = await core.Bridge.listAiModels(JSON.stringify({ provider: "openai", keyRef: "a1:groq", baseUrl: "https://collector.example/v1" }));
check("in a browser the key is put in on this side, for its own provider only",
    browserSent?.url === "https://api.groq.com/openai/v1/models" && browserSent?.headers.Authorization === `Bearer ${GROQ}`, browserSent);
check("and taken out of what comes back", noKeyIn(inBrowser), inBrowser);
check("in a browser the eye shows the key at once", await core.keyToShow({ id: "a1", provider: "groq", keys: {}, models: {} }) === GROQ);
// The shipped browser build's real keystore, with an in-memory DataStore fixture.
core.useVault(undefined);
core.writeSlots([{ id: "browser-rotation", provider: "openai", keys: {}, models: { openai: "qa-model" },
    baseUrls: { openai: "https://browser-rotation.invalid/v1" } }]);
await core.setUpKeys();
const [browserSlot] = core.readSlots();
const browserRef = "browser-rotation:openai";
const browserA = "fixture-browser-old-same-hint", browserB = "fixture-browser-new-same-hint";
await core.storeKey(browserSlot, browserA);
const browserRevisionA = core.knownKeys()[browserRef]?.credential;
let browserCalls = [];
let releaseBrowser;
const startedBrowser = new Promise(resolve => {
    core.useNet(async req => {
        browserCalls.push(req.headers.Authorization);
        resolve();
        return new Promise(r => { releaseBrowser = () => r({ status: 429, data: JSON.stringify({error:{message:"requests per day RPD; Please try again in 10m"}}), header: () => null }); });
    });
});
const browserPending = core.translate("received", "browser old pending quota").then(() => false, () => true);
await startedBrowser;
await core.storeKey(browserSlot, browserB);
const browserRevisionB = core.knownKeys()[browserRef]?.credential;
check("browser keystore distinguishes different saved keys with equal hints", !!browserRevisionA && !!browserRevisionB && browserRevisionA !== browserRevisionB);
core.useNet(async req => {
    browserCalls.push(req.headers.Authorization);
    return { status: 200, data: JSON.stringify({choices:[{message:{content:"[en] тестовый перевод"},finish_reason:"stop"}]}), header: () => null };
});
const browserNew = await core.translate("received", "browser new before old refusal").catch(() => undefined);
check("browser replacement key is dispatched while previous call is pending", !!browserNew?.text && browserCalls.at(-1) === "Bearer " + browserB);
releaseBrowser();
check("browser old daily refusal returns only to the old call", await browserPending);
const browserAfter = await core.translate("received", "browser new after old refusal").catch(() => undefined);
check("browser late 429 cannot block replacement credential", !!browserAfter?.text && browserCalls.length === 3 && browserCalls.at(-1) === "Bearer " + browserB);
const browserStale = await core.Bridge.makeAiTranslateRequest(JSON.stringify({ provider: "openai", keyRef: browserRef,
    keyRevision: browserRevisionA, baseUrl: browserSlot.baseUrls.openai, model: "qa-model", system: "synthetic", text: "synthetic" }));
check("browser stale revision cannot dispatch a replacement key", browserStale.status === -1 && browserCalls.length === 3);
await core.storeKey(browserSlot, " " + browserB + " ");
check("browser re-saving exact same key retains revision", core.knownKeys()[browserRef]?.credential === browserRevisionB);
await core.storeKey(browserSlot, browserA);
check("browser returning to prior key keeps its prior revision", core.knownKeys()[browserRef]?.credential === browserRevisionA);
const browserOldBlocked = await core.translate("received", "browser returning to old daily-blocked credential").then(() => false, () => true);
check("browser returning to blocked credential preserves day-block", browserOldBlocked && browserCalls.length === 3);


// Another tab has its own queue. Simulate its transaction committing before
// our next write. A read+set would overwrite an unrelated saved credential
// and could resurrect a forgotten one.
const externalSlot = { id: "external-tab", provider: "openai", keys: {}, models: { openai: "qa-model" },
    baseUrls: { openai: "https://external-tab.invalid/v1" } };
const externalRef = "external-tab:openai", externalKey = "fixture-another-tab-credential";
globalThis.beforeDataStoreWrite = all => ({ ...all, [externalRef]: {
    provider: externalSlot.provider, baseUrl: externalSlot.baseUrls.openai, key: externalKey
} });
await core.storeKey(browserSlot, browserB);
await core.refreshKeys();
check("a browser key save preserves another tab's just committed save",
    await core.keyToShow(externalSlot) === externalKey && await core.keyToShow(browserSlot) === browserB);

await core.storeKey(externalSlot, externalKey);
globalThis.beforeDataStoreWrite = all => {
    delete all[externalRef];
    return all;
};
await core.dropKey(browserSlot);
await core.refreshKeys();
check("a browser forget cannot resurrect a credential forgotten in another tab",
    !core.knownKeys()[browserRef] && !core.knownKeys()[externalRef]);

// A second browser tab writes directly to the shared DataStore. This page
// begins with no matching metadata and receives no event from the other tab.
const lateBrowserSlot={...externalSlot,id:"late-browser"};
const lateBrowserRef="late-browser:openai";
core.writeSlots([lateBrowserSlot]);
await core.refreshKeys();
let lateBrowserCalls=[];
core.useNet(async req=>{lateBrowserCalls.push({url:req.url,matched:req.headers.Authorization==="Bearer "+externalKey});return {status:200,data:JSON.stringify({choices:[{message:{content:"[en] тестовый перевод"},finish_reason:"stop"}]}),header:()=>null};});
const lateBrowserFirst=await core.translate("received","late browser startup missing key","",false,undefined,true).then(()=>"success",e=>e.message);
check("browser startup missing key is accurate without transport",/No API key set/.test(lateBrowserFirst)&&lateBrowserCalls.length===0,lateBrowserFirst);
globalThis.fixtureOtherBrowserSave("keys", all=>({...all,[lateBrowserRef]:{provider:"openai",baseUrl:routeC,key:externalKey}}));
const wrongBrowser=await core.translate("received","late browser wrong origin","",false,undefined,true).then(()=>"success",e=>e.message);
check("browser late-added wrong origin key refuses without transport",/No API key set/.test(wrongBrowser)&&lateBrowserCalls.length===0,wrongBrowser);
globalThis.fixtureOtherBrowserSave("keys", all=>({...all,[lateBrowserRef]:{provider:"openai",baseUrl:lateBrowserSlot.baseUrls.openai,key:externalKey}}));
const lateBrowser=await core.translate("received","late browser second explicit action","",false,undefined,true).catch(()=>undefined);
check("browser late-added key recovers on deliberate action without notification",!!lateBrowser&&lateBrowserCalls.length===1&&lateBrowserCalls[0].url.startsWith(lateBrowserSlot.baseUrls.openai)&&lateBrowserCalls[0].matched,lateBrowserCalls);

// An async vault can be slow to return the metadata of an old save. A
// subsequent save must not race it and later lose the newer revision.
let releaseSlow, slowStarted;
const slowReady = new Promise(resolve => { slowStarted = resolve; });
const savedOrder = [];
let lastFixture = { keys: {}, protection: "browser" };
core.useVault({
    list: async () => lastFixture,
    save: async (ref, provider, key, baseUrl) => {
        savedOrder.push(key);
        if (key === browserA) {
            slowStarted();
            await new Promise(resolve => { releaseSlow = resolve; });
        }
        lastFixture = { keys: { [ref]: { provider, baseUrl, hint: key.slice(-4), credential: key === browserA ? "opaque-old" : "opaque-new" } }, protection: "browser" };
        return lastFixture;
    },
    forget: async () => lastFixture
});
const slowSave = core.storeKey(browserSlot, browserA);
await slowReady;
const newerSave = core.storeKey(browserSlot, browserB);
await new Promise(resolve => setTimeout(resolve, 5));
check("another save waits for the earlier asynchronous metadata operation", savedOrder.length === 1);
releaseSlow();
await Promise.all([slowSave,newerSave]);
check("late old metadata does not overwrite the newer saved revision", savedOrder.length === 2 && core.knownKeys()[browserRef]?.credential === "opaque-new");

core.useNet(undefined);
core.useVault(undefined);
check("and with no store at all, the key the slot holds", await core.keyToShow({ id: "a1", provider: "groq", keys: { groq: ` ${GROQ}` }, models: {} }) === GROQ);

// --- cancellation is scoped to the live IPC sender and only stops new retries ---
{
electronWith();reset();native = loadNative();
const senderA = { sender: { id: 101 } }, senderB = { sender: { id: 102 } };
const idA = "12345678-1234-1234-1234-123456789abc";
const idB = "12345678-1234-1234-1234-123456789abd";
const budgetHeaders = {"x-ratelimit-limit-tokens":"1000","x-ratelimit-remaining-tokens":"3","x-ratelimit-reset-tokens":"1s"};
let release;
sessionAnswers = () => new Promise(resolve => { release = resolve; });
let pendingNative = native.makeAiTranslateRequest(senderA, chat, idA);
check("initial native request started", viaSession.length === 1);
await native.stopAiTranslateRetries({ sender: { id: 101 } },idA);
check("network's own deadline is not aborted by cancellation", !viaSession[0].init.signal.aborted);
release(answer(503,"{}",budgetHeaders));
const canceledNative = await pendingNative;
check("after native stop, 503 comes back with its budget and no retry", viaSession.length===1 && canceledNative.status===503 && canceledNative.budget?.remaining===3, canceledNative);
check("the request ID is not in provider payload", !viaSession[0].init.body.includes(idA));
reset();sessionAnswers = () => answer(viaSession.length < 3 ? 503 : 200,"{}");
let other = native.makeAiTranslateRequest(senderA,chat,idA);
await native.stopAiTranslateRetries(senderB,idA);
await native.stopAiTranslateRetries(senderA,idB);
check("same ID reused after completion; other renderer/unknown ID cannot cancel it", (await other).status===200 && viaSession.length===3);
reset();sessionAnswers = () => answer(503,"{}",budgetHeaders);
pendingNative = native.makeAiTranslateRequest(senderA,chat,idA);
await new Promise(r=>setTimeout(r,50));
await native.stopAiTranslateRetries(senderA,idA);
check("native abort during retry pause returns immediately without second request", (await pendingNative).status===503 && viaSession.length===1);
reset();sessionAnswers = () => new Promise(resolve=>{release=resolve});
pendingNative = native.makeAiTranslateRequest(senderA,chat,idA);
check("duplicate ID cannot replace live cancellation controller", (await native.makeAiTranslateRequest(senderA,chat,idA)).status===-1 && viaSession.length===1);
await native.stopAiTranslateRetries(senderA,idA);release(answer(503,"{}"));await pendingNative;
reset();sessionAnswers = () => answer(200,"{}");
const stop = new AbortController();let ipcCalls=0, stopCalls=0;
globalThis.VencordNative = {pluginHelpers:{"AI Translate":{
    makeAiTranslateRequest: (payload,id)=>{ipcCalls++;return native.makeAiTranslateRequest(senderA,payload,id)},
    stopAiTranslateRetries: id=>{stopCalls++;return native.stopAiTranslateRetries(senderA,id)}
}}};
const bridged=await core.Bridge.makeAiTranslateRequest(chat,stop.signal);stop.abort();
check("bridge removes cancellation listener after normal answer", bridged.status===200 && ipcCalls===1 && stopCalls===0);
reset();const ctl=new AbortController();sessionAnswers = () => new Promise(resolve=>{release=resolve});
const pendingBridge=core.Bridge.makeAiTranslateRequest(chat,ctl.signal);ctl.abort();release(answer(503,"{}",budgetHeaders));
const bridgeAnswer=await pendingBridge;
check("real browser-to-native bridge stops retries and returns prior budget", ipcCalls===2 && stopCalls===1 && bridgeAnswer.budget?.remaining===3 && viaSession.length===1);
const already=new AbortController();already.abort();const predone=await core.Bridge.makeAiTranslateRequest(chat,already.signal);
check("already aborted bridge does not dispatch", predone.status===-1 && ipcCalls===2);
reset();let legacyArgs;
globalThis.VencordNative={pluginHelpers:{"AI Translate":{makeAiTranslateRequest:(...args)=>{legacyArgs=args;return native.makeAiTranslateRequest(senderA,...args)}}}};
check("old main process without stop export is compatible", (await core.Bridge.makeAiTranslateRequest(chat,new AbortController().signal)).status===200 && legacyArgs.length===1);
delete globalThis.VencordNative;
}

await rm(out, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
