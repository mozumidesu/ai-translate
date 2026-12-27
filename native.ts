/*
 * AI Translate — provider requests from Electron's main process.
 *
 * No CORS here, and requests take Chromium's route, Discord's proxy included.
 * The API keys are kept here too, encrypted on the disk: the renderer, where
 * every other plugin runs, saves a key, forgets one and names one by
 * reference in a request. A key goes back only to be shown, and only once the
 * person said yes in a window of the system's own, which a plugin can open but
 * not answer. What each provider wants is in
 * providers.ts, which knows nothing about Electron, so the same code also
 * serves the browser version; this file is the desktop's end of it, plus the
 * updating, which only an installed copy on a disk can do.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { app, BrowserWindow, dialog, IpcMainInvokeEvent, safeStorage, session } from "electron";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";

import { channelRoot } from "./core/builds";
import { failureOf, Net, netOf } from "./core/net";
import { tIn } from "./core/locales";
import { listModels, postFeedback, sendChat, type Result } from "./core/providers";
import { providerName } from "./core/slots";
import { credentialTag, hintOf, KeyState, Protection, savable, StoredKey, withSavedKey } from "./core/vault";
import { VERSION } from "./core/version";

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

let chromium: Fetcher | undefined;
let own: ReturnType<typeof session.fromPartition> | undefined;

/**
 * The way out Discord's own traffic takes: Chromium's network stack, which
 * follows the system proxy, a PAC file, --proxy-server and Chromium's DNS.
 * The global fetch here is Node's and follows none of them, so behind a VPN
 * running as a system proxy these requests left from the real address. The
 * session is the plugin's own and kept in memory: Discord's cookies, cache and
 * the hooks set on its default session stay out of it, while the proxy, which
 * Chromium keeps for the whole app, is the same. No cookies, as with Node's.
 */
function fetcher(): Fetcher {
    if (chromium) return chromium;

    try {
        const ses = session.fromPartition("ai-translate");
        // Electron 25 and later.
        if (typeof ses.fetch === "function") {
            own = ses;
            return chromium = (url, init) => ses.fetch(url, { ...init, credentials: "omit" });
        }
    } catch {
        // No session before the app is ready.
    }

    return (url, init) => fetch(url, init);
}

/** A proxy on this computer is named; one elsewhere only said to be, since a log is pasted in public. */
const hideRemote = (route: string) => route.replace(/\b([A-Z0-9]+) +(\[[^\]]*\]|[^\s:;]+):(\d+)/g, (all, scheme, host, port) =>
    /^(?:127\.|localhost$|\[::1\]$)/i.test(host) ? all : `${scheme} remote:${port}`);

/**
 * Which way a request that failed went, as Chromium resolves it for that
 * address: "DIRECT", or the proxy it took. Without it a 403 from a provider
 * could not say whether the request went through the VPN or round it.
 */
async function routeOf(url: string) {
    if (!own) return "Node, no proxy";

    try {
        return `Chromium, ${hideRemote(await own.resolveProxy(url))}`;
    } catch {
        return "Chromium";
    }
}

const send = netOf((url, init) => fetcher()(url, init));

const net: Net = async request => {
    const res = await send(request);
    return res.status >= 200 && res.status < 300 ? res : { ...res, route: await routeOf(request.url) };
};

// --- the keys ---
//
// Every function exported from this file can be called from the renderer, by
// any plugin, through VencordNative.pluginHelpers. So none of them returns a
// key or anything a key could be read back from, and a saved key goes only to
// the provider it was saved for: Other's only to the server of its address.
// Another plugin can still have a request made with it, and read the answer;
// it cannot have the key.

/**
 * In Discord's own data folder, where Electron's encryption key lives too, so
 * each of Stable, PTB and Canary keeps its own keys: one could not decrypt
 * another's anyway.
 */
const keysFile = () => join(app.getPath("userData"), "ai-translate-keys.json");

interface KeyFile {
    version: 1;
    keys: Record<string, SavedEntry>;
}

interface SavedEntry {
    provider: string;
    baseUrl: string;
    /** The key, encrypted by safeStorage or only written out, in base64. */
    value: string;
    encrypted: boolean;
}

/** The keys this process can read, and those it cannot yet: a keyring that is locked now may open later. */
let keys: Record<string, StoredKey> | undefined;
let locked: Record<string, SavedEntry> = Object.create(null);

const hasRef = <T>(record: Record<string, T>, ref: string) => Object.prototype.hasOwnProperty.call(record, ref);

function canEncrypt() {
    try {
        return safeStorage.isEncryptionAvailable();
    } catch {
        return false;
    }
}

/** How well the file is kept, said plainly in the log. */
function protection(): Protection {
    if (!canEncrypt()) return "none";
    try {
        // Linux with no keyring: Chromium encrypts with a fixed password, which is no secret.
        if (process.platform === "linux" && safeStorage.getSelectedStorageBackend?.() === "basic_text") return "basic";
    } catch {
        // An Electron before 28 cannot say; the keyring is taken to be there.
    }
    return "system";
}

function readKeys() {
    if (keys) return keys;
    keys = Object.create(null) as Record<string, StoredKey>;
    locked = Object.create(null);

    let file: KeyFile;
    try {
        file = JSON.parse(readFileSync(keysFile(), "utf8"));
    } catch {
        // None saved yet.
        return keys;
    }

    for (const [ref, entry] of Object.entries(file?.keys ?? {})) {
        if (!entry || typeof entry.value !== "string") continue;
        try {
            const data = Buffer.from(entry.value, "base64");
            const key = entry.encrypted ? safeStorage.decryptString(data) : data.toString("utf8");
            if (key) keys[ref] = { provider: String(entry.provider), baseUrl: String(entry.baseUrl ?? ""), key };
        } catch {
            // Kept as it is, unread, rather than lost with the next save.
            locked[ref] = entry;
        }
    }

    return keys;
}

function writeKeys() {
    const encrypted = canEncrypt();
    const file: KeyFile = { version: 1, keys: { ...locked } };

    for (const [ref, { provider, baseUrl, key }] of Object.entries(readKeys())) {
        const data = encrypted ? safeStorage.encryptString(key) : Buffer.from(key, "utf8");
        file.keys[ref] = { provider, baseUrl, value: data.toString("base64"), encrypted };
    }

    // Whole or not at all, and readable by this user alone where the system has such a thing.
    const path = keysFile();
    writeFileSync(`${path}.new`, JSON.stringify(file), { mode: 0o600 });
    renameSync(`${path}.new`, path);
}

/** What the renderer may know: each key's provider, address and last four characters. */
async function keyState(): Promise<KeyState> {
    const listed: KeyState["keys"] = {};
    for (const [ref, { provider, baseUrl, key }] of Object.entries(readKeys()))
        listed[ref] = { provider, baseUrl, hint: hintOf(key), credential: await credentialTag(key, ref) };

    return { keys: listed, protection: protection() };
}

export async function aiTranslateKeys(_: IpcMainInvokeEvent) {
    return keyState();
}

/** Keeps a key. One that cannot be kept, see savable, is left out and the list says so by not having it. */
export async function saveAiTranslateKey(_: IpcMainInvokeEvent, ref: string, provider: string, key: string, baseUrl: string) {
    const saved = savable(ref, provider, key, baseUrl);
    if (saved) {
        readKeys()[ref] = saved;
        delete locked[ref];
        writeKeys();
    }

    return keyState();
}

export async function forgetAiTranslateKeys(_: IpcMainInvokeEvent, refs: string[]) {
    const all = readKeys();
    const gone = (Array.isArray(refs) ? refs : []).filter(ref => typeof ref === "string" && (hasRef(all, ref) || hasRef(locked, ref)));

    for (const ref of gone) {
        delete all[ref];
        delete locked[ref];
    }
    if (gone.length) writeKeys();

    return keyState();
}

/** A key saved here, by reference. Never exported: an export is a door to the renderer. */
const savedKey = (ref: string) => (hasRef(readKeys(), ref) ? readKeys()[ref] : undefined);

/** One question at a time: a plugin asking over and over gets one window, not a pile. */
let asking = false;

/**
 * The key itself, for the eye beside it, once the person said yes. Any plugin
 * can call this, so the question is the system's own window, worded here in
 * the language the plugin shows and naming the provider from what is saved:
 * the caller chooses neither. Saying no, or a second call while one waits,
 * gives nothing.
 */
export async function showAiTranslateKey(event: IpcMainInvokeEvent, ref: string, locale: string) {
    const saved = typeof ref === "string" ? savedKey(ref) : undefined;
    if (!saved || asking) return undefined;

    const say = (key: string, values?: Record<string, string | number>) => tIn(locale, key, values);
    const options = {
        type: "question" as const,
        title: "AI Translate",
        message: say("apiKey.showAsk", { provider: providerName(saved.provider, saved.baseUrl, say) }),
        detail: say("apiKey.showWhy"),
        buttons: [say("apiKey.show"), say("apiKey.keepHidden")],
        defaultId: 1,
        cancelId: 1,
        noLink: true
    };

    asking = true;
    try {
        const window = event?.sender ? BrowserWindow.fromWebContents(event.sender) : null;
        const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
        return response === 0 ? savedKey(ref)?.key : undefined;
    } catch {
        return undefined;
    } finally {
        asking = false;
    }
}

// IDs are scoped to the invoking renderer, so one client's cancellation cannot
// stop a request in another window. Only live requests are kept; unknown IDs
// are harmless and the table is cleaned after each request settles.
const requests = new Map<number, Map<string, AbortController>>();
const isRequestId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

export async function makeAiTranslateRequest(event: IpcMainInvokeEvent, payload: string, id?: string): Promise<Result> {
    const sender = event.sender?.id;
    if (!isRequestId(id) || sender === undefined) return withSavedKey(payload, savedKey, p => sendChat(net, p));
    const active = requests.get(sender) ?? new Map<string, AbortController>();
    requests.set(sender, active);
    // Never replace a live request's cancellation handle.
    if (active.has(id)) return { status: -1, data: "duplicate request id" };
    const stop = new AbortController();
    active.set(id, stop);
    try {
        return await withSavedKey(payload, savedKey, p => sendChat(net, p, stop.signal));
    } finally {
        active.delete(id);
        if (!active.size) requests.delete(sender);
    }
}

/** Do not abort the current fetch: let its response account for provider usage. */
export async function stopAiTranslateRetries(event: IpcMainInvokeEvent, id: string) {
    const sender = event.sender?.id;
    if (isRequestId(id) && sender !== undefined) requests.get(sender)?.get(id)?.abort();
}

/** Model ids a provider currently offers, so nobody has to type one by hand. */
export async function listAiModels(_: IpcMainInvokeEvent, payload: string) {
    return withSavedKey(payload, savedKey, p => listModels(net, p));
}

/** Posts to the relay; only the relay knows the Discord webhook behind it. */
export async function sendAiTranslateFeedback(_: IpcMainInvokeEvent, payload: string) {
    const { endpoint, body } = JSON.parse(payload) as { endpoint: string; body: object; };

    // Which build the report came from, so it can be checked against that
    // exact version. The form does not know it; this process does.
    // The plugin's version goes first and the build follows in brackets, the
    // same from every copy (browserBuild in core/bridge.ts writes it for a
    // browser). A report from a testing build says so: the version number
    // alone cannot, because it is the same one the last release carries.
    const info = installedInfo();
    const which = info ? info.channel === "testing" ? `${info.build} testing` : info.build : "dev";

    return postFeedback(net, endpoint, { ...body, build: `${VERSION} (${which})` });
}

// --- updates ---
//
// An installed copy runs a ready-made build: Vencord with this plugin inside,
// made by the build robot on GitHub (build/github.sh) whenever Vencord or a
// release of the plugin changes. Updating is swapping those files for newer
// ones; nothing is ever built on the user's computer.

/** The files Discord loads, named as Vencord's own updater names them. */
const BUILD_FILES = ["patcher.js", "preload.js", "renderer.js", "renderer.css"];

/** Vencord runs from its dist folder, and this code is part of it. */
const DIST = __dirname;

/** Which build this is. The install command and every update write it. */
const BUILD_INFO = join(DIST, "build.json");

/** What that file was called before it was renamed: still read, never written. */
const OLD_BUILD_INFO = join(DIST, "ait-build.json");

interface BuildInfo {
    build: string;
    /** Which channel it came from. Copies installed before there were two carry none. */
    channel?: string;
    vencord?: string;
    plugin?: string;
    date?: string;
}

function installedInfo(): BuildInfo | null {
    for (const path of [BUILD_INFO, OLD_BUILD_INFO]) {
        try {
            const info = JSON.parse(readFileSync(path, "utf8")) as BuildInfo;
            if (info?.build) return info;
        } catch {
            // Not there, or not readable: try the other name.
        }
    }

    return null;
}

const installedBuild = () => installedInfo()?.build ?? null;

/** What this copy is, for the version line in the settings. */
export async function whichBuild(_: IpcMainInvokeEvent) {
    const info = installedInfo();
    return { build: info?.build ?? "", channel: info ? info.channel ?? "release" : "" };
}

async function latestBuild(channel?: string): Promise<BuildInfo> {
    const res = await fetcher()(`${channelRoot(channel)}/build.json`, { headers: { "Cache-Control": "no-cache" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const info = JSON.parse(await res.text()) as BuildInfo;
    if (typeof info?.build !== "string" || !info.build.trim()) throw new Error("no build named");
    const expected = channel === "testing" ? "testing" : "release";
    // Old stable mirrors did not identify their channel. Testing metadata
    // must be labelled, and explicitly different metadata never updates.
    if (info.channel !== expected && (expected === "testing" || info.channel !== undefined))
        throw new Error(`expected ${expected} build metadata`);
    return info;
}

export async function checkAiTranslateUpdate(_: IpcMainInvokeEvent, channel?: string) {
    // A copy built from source, the developer's own among them, carries no
    // build info: whoever builds it keeps it up to date, not this.
    const installed = installedBuild();
    if (!installed) return { state: "dev" as const, details: "" };

    try {
        // Switching channels is an update like any other: the build the other
        // channel hands out is a different one, so there is something to install.
        const { build } = await latestBuild(channel);
        return { state: build !== installed ? "available" as const : "current" as const, details: "" };
    } catch (e) {
        return { state: "offline" as const, details: failureOf(e) };
    }
}

/** Downloads the latest build and puts it where the running one is. */
export async function installAiTranslateUpdate(_: IpcMainInvokeEvent, channel?: string) {
    if (!installedBuild()) return { ok: false, details: "not an installed copy" };

    try {
        const info = await latestBuild(channel);

        // Everything arrives before anything is replaced: a dropped
        // connection leaves the old build whole, not half of each.
        const files = await Promise.all(BUILD_FILES.map(async name => {
            const res = await fetcher()(`${channelRoot(channel)}/${encodeURIComponent(info.build)}/${name}`, { cache: "no-store" });
            if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);

            const data = Buffer.from(await res.arrayBuffer());
            if (!data.length) throw new Error(`${name} came back empty`);
            return [name, data] as const;
        }));

        for (const [name, data] of files) writeFileSync(join(DIST, `${name}.new`), data);
        for (const [name] of files) renameSync(join(DIST, `${name}.new`), join(DIST, name));

        // Last, so an interrupted update is simply offered again. The channel
        // written down is the one these files were taken from, whatever the
        // published file says of itself.
        writeFileSync(BUILD_INFO, JSON.stringify({ ...info, channel: channel === "testing" ? "testing" : "release" }));

        // A copy installed before the rename left its own; one name is enough.
        try {
            unlinkSync(OLD_BUILD_INFO);
        } catch {
            // It was not there, which is the normal case.
        }

        return { ok: true, details: "" };
    } catch (e) {
        return { ok: false, details: failureOf(e) };
    }
}
