/*
 * AI Translate — where the keys are kept, when not in the settings.
 *
 * A key in the settings is readable by whatever reads them: on the desktop,
 * every other plugin and any code in Discord's window, and Vencord's backup
 * file and Cloud Sync carry it along. A host with a better place installs a
 * vault here. The core then knows of a key only that it is there, what it is
 * for and its last four characters; a request names the key by reference, and
 * whoever holds it puts it in on the way out. The key itself comes back only
 * when the person asks to see it, see show. With no vault the keys stay in
 * the slots, as before: what web/, the tests and the Telegram app hand over.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { withoutKey } from "./log";
import { cleanAddress, cleanKey, PROVIDER_IDS } from "./providers";

/** What the renderer may know of a saved key. Never the key. */
export interface KeyInfo {
    provider: string;
    /** Other's address, the only place its key may go. Empty for the rest. */
    baseUrl: string;
    /** The key's last four characters, or nothing for one too short to spare them. */
    hint: string;
    /** A process-local, opaque discriminator for quota bookkeeping, never the key. */
    credential?: string;
}

export type KeyList = Record<string, KeyInfo>;

/**
 * How the keys are kept, for the log: "system" encrypted by the operating
 * system's keychain, "basic" with Chromium's fixed password where Linux has no
 * keyring, "none" in a file as they are, "browser" in the browser's storage
 * for discord.com.
 */
export type Protection = "system" | "basic" | "none" | "browser";

export interface KeyState {
    keys: KeyList;
    protection: Protection;
}

/** A key as its holder keeps it. Only ever seen where the request is made. */
export interface StoredKey {
    provider: string;
    baseUrl: string;
    key: string;
}

export interface Vault {
    list(): Promise<KeyState>;
    save(ref: string, provider: string, key: string, baseUrl: string): Promise<KeyState>;
    forget(refs: string[]): Promise<KeyState>;
    /**
     * The key itself, for a vault on the same side as the request: a browser,
     * which has no other process. The desktop's has none, and nothing on the
     * renderer's side can get a key out of it.
     */
    reveal?(ref: string): Promise<StoredKey | undefined>;
    /**
     * The key itself, to put in the field when the person asked to see it.
     * The desktop's asks them first, in a window of the system's own that no
     * plugin can answer for them. Without it a vault shows what reveal gives.
     */
    show?(ref: string): Promise<string | undefined>;
}

let vault: Vault | undefined;
let state: KeyState = { keys: {}, protection: "none" };
let settled: Promise<unknown> = Promise.resolve();
// A vault's metadata is now computed asynchronously. Apply reads and writes
// in the order they were requested, so a late old list cannot restore an old
// revision after a newer save. Switching vaults starts a separate queue.
let vaultEpoch = 0;
let stateQueue: Promise<unknown> = Promise.resolve();
// Keep only live waiters. An unresponsive holder may leave the list pending,
// but no cancelled or timed-out translation needs to stay attached to it.
let missingList: { listeners: Set<() => void> } | undefined;

/**
 * The host's setting up of its vault, moving keys in included. A translation
 * asked for meanwhile waits for it, rather than finding no key and saying so.
 */
export const settlingKeys = (work: Promise<unknown>) => {
    settled = work.catch(() => undefined);
    return work;
};

export const keysSettled = () => settled;

/** A host with somewhere better than the settings says so here; undefined puts the keys back in the slots. */
export const useVault = (chosen: Vault | undefined) => {
    vault = chosen;
    vaultEpoch++;
    stateQueue = Promise.resolve();
    state = { keys: {}, protection: "none" };
    const previous = missingList;
    missingList = undefined;
    previous?.listeners.forEach(finish => finish());
    previous?.listeners.clear();
};

export const vaultIn = () => vault;
export const knownKeys = () => state.keys;
export const protection = () => state.protection;

async function updateKeyState(work: (selected: Vault) => Promise<KeyState>) {
    const selected = vault;
    const epoch = vaultEpoch;
    if (!selected) return state;
    const pending = stateQueue.then(async () => {
        if (epoch !== vaultEpoch) return state;
        const next = await work(selected);
        if (epoch === vaultEpoch) state = next;
        return state;
    });
    stateQueue = pending.catch(() => undefined);
    return pending;
}

export const refreshKeys = () => updateKeyState(selected => selected.list());

/** Share a missing-key list among current requests, on this vault epoch.
 * Neither a list error nor abandoning a waiter changes the queued key state. */
export function watchMissingKeyRefresh(finish: () => void): () => void {
    if (!missingList) {
        const job = { listeners: new Set<() => void>() };
        missingList = job;
        const done = () => {
            if (missingList === job) missingList = undefined;
            job.listeners.forEach(listener => listener());
            job.listeners.clear();
        };
        void refreshKeys().then(done, done);
    }
    const job = missingList;
    job.listeners.add(finish);
    return () => { job.listeners.delete(finish); };
}


export const saveKey = (ref: string, provider: string, key: string, baseUrl: string) =>
    updateKeyState(selected => selected.save(ref, provider, key, baseUrl));

export async function forgetKeys(refs: string[]) {
    return refs.length ? updateKeyState(selected => selected.forget(refs)) : state;
}

/** A saved key to show in the field, if its holder will hand it over. */
export async function shownKey(ref: string): Promise<string | undefined> {
    if (!vault) return undefined;
    if (vault.show) return vault.show(ref);
    return (await vault.reveal?.(ref))?.key;
}

// Only the key holder computes this. A non-extractable, session-only HMAC key
// makes the same credential recognizable without exposing a reusable hash.
// Quotas are in memory too: no credential tag or HMAC key needs to be saved.
let credentialSecret: Promise<CryptoKey> | undefined;
export async function credentialTag(key: string, ref: string): Promise<string | undefined> {
    if (!key) return undefined;
    try {
        const subtle = globalThis.crypto.subtle;
        credentialSecret ??= subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
        const bytes = new Uint8Array(await subtle.sign("HMAC", await credentialSecret, new TextEncoder().encode(JSON.stringify([ref, key]))));
        return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    } catch {
        // Older hosts without Web Crypto still retain the conservative slot quota.
        return undefined;
    }
}

/** Enough to tell two keys apart on screen, and no more. */
export const hintOf = (key: string) => (key.length >= 16 ? key.slice(-4) : "");

/**
 * Scheme and authority, up to the first character that ends them for a URL
 * parser. Two addresses that agree on this go to the same server, whatever
 * follows; anything else is a different place.
 */
const originOf = (address: string) =>
    /^([a-z][\w+.-]*:\/\/[^/?#\\]*)/i.exec(cleanAddress(address))?.[1].toLowerCase() ?? "";

export const sameOrigin = (a: string, b: string) => {
    const was = originOf(a);
    return !!was && was === originOf(b);
};

/** A reference names a slot and a provider: letters, digits and a little punctuation, briefly. */
const REF = /^[\w.-]{1,40}:[a-z]{1,20}$/;

/**
 * Whether a key handed over for saving can be kept. A provider nobody knows,
 * a reference that is not one, a key that is empty or far longer than any
 * real one, or Other with no address to bind its key to, are refused.
 */
export function savable(ref: unknown, provider: unknown, key: unknown, baseUrl: unknown): StoredKey | undefined {
    if (typeof ref !== "string" || !REF.test(ref)) return undefined;
    if (typeof provider !== "string" || !PROVIDER_IDS.includes(provider)) return undefined;

    const clean = cleanKey(key);
    if (!clean || clean.length > 4096) return undefined;

    const address = provider === "openai" ? cleanAddress(baseUrl) : "";
    if (provider === "openai" && !originOf(address)) return undefined;

    return { provider, baseUrl: address, key: clean };
}

/** What a request that names a key nobody has answers, without going anywhere. */
export const NO_SAVED_KEY = "no key is saved for this slot";
export const SAVED_ROUTE_CHANGED = "saved API key belongs to a different server; refresh provider settings";
/** The saved credential changed after the caller took its quota snapshot. */
export const KEY_CHANGED = "saved API key changed before request";

/**
 * Sends a request that names its key by reference, with the key put in. The
 * key goes only where it was saved for: its own provider, and for Other an
 * address on the server it was saved with. A mismatched Other address is
 * refused, not silently redirected to a different server. What
 * comes back has the key taken out, should the provider quote it. A request
 * that carries its key itself, as one from a host with no vault does, goes as
 * it is.
 */
export async function withSavedKey<R extends { status: number; data: string; }>(
    payload: string,
    lookup: (ref: string) => StoredKey | undefined | Promise<StoredKey | undefined>,
    send: (payload: string) => Promise<R>
): Promise<R> {
    let request: any;
    try {
        request = JSON.parse(payload);
    } catch {
        return send(payload);
    }

    if (!request || typeof request.keyRef !== "string") return send(payload);

    const saved = await lookup(request.keyRef);
    // Shaped for both callers: a chat reads status and data, a model list its models too.
    if (!saved) return { status: -1, data: NO_SAVED_KEY, models: [], notSent: true } as unknown as R;

    const { keyRef: _, keyRevision: _revision, ...rest } = request;
    // The fresh vault might have been changed in another window since
    // the caller read its metadata. Never send translation text to a
    // different server than the Other route selected by the caller.
    if (saved.provider === "openai" && (rest.provider !== "openai" || !sameOrigin(saved.baseUrl, String(rest.baseUrl ?? ""))))
        return { status: -1, data: SAVED_ROUTE_CHANGED, models: [], notSent: true } as unknown as R;
    // A changed route is never eligible for a credential-only retry.
    if (typeof request.keyRevision === "string" && request.keyRevision !== await credentialTag(saved.key, request.keyRef))
        return { status: -1, data: KEY_CHANGED, models: [], notSent: true } as unknown as R;
    const baseUrl = saved.provider === "openai" ? cleanAddress(rest.baseUrl) : saved.baseUrl;

    const answer = await send(JSON.stringify({ ...rest, provider: saved.provider, baseUrl, apiKey: saved.key }));
    return { ...answer, data: withoutKey(String(answer.data ?? ""), saved.key) };
}
