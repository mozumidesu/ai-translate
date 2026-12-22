/*
 * AI Translate — where Vencord's copy keeps the API keys.
 *
 * On the desktop, in the main process (native.ts): encrypted on the disk, and
 * handed back to Discord's window, where every other plugin runs, only for the
 * eye, once the person said yes in a window of the system's own. In a
 * browser there is no such process. There the keys go to a database of their
 * own in the browser's storage for discord.com: out of Vencord's settings, so
 * out of Vencord.Settings, its backup file and its Cloud Sync, but any code
 * running on discord.com can still open it. Nothing in a page can do better.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";

import { nativeVault, onDesktop } from "./core/bridge";
import { record } from "./core/log";
import { moveKeysToVault } from "./core/slots";
import { hintOf, KeyState, protection, refreshKeys, savable, settlingKeys, StoredKey, useVault, Vault } from "./core/vault";

/** A database of its own, opened only in a browser: on the desktop there is nothing to put in it. */
let store: DataStore.UseStore | undefined;
const keyStore = () => (store ??= DataStore.createStore("AITranslateKeys", "keys"));
const KEYS = "keys";

async function stored(): Promise<Record<string, StoredKey>> {
    const all = await DataStore.get<Record<string, StoredKey>>(KEYS, keyStore());
    return all && typeof all === "object" ? all : {};
}

function stateOf(all: Record<string, StoredKey>): KeyState {
    const keys: KeyState["keys"] = {};
    for (const [ref, { provider, baseUrl, key }] of Object.entries(all))
        keys[ref] = { provider, baseUrl, hint: hintOf(key) };

    return { keys, protection: "browser" };
}

const browserVault: Vault = {
    list: async () => stateOf(await stored()),

    async save(ref, provider, key, baseUrl) {
        const all = await stored();
        const saved = savable(ref, provider, key, baseUrl);
        if (saved) {
            all[ref] = saved;
            await DataStore.set(KEYS, all, keyStore());
        }
        return stateOf(all);
    },

    async forget(refs) {
        const all = await stored();
        const gone = refs.filter(ref => Object.prototype.hasOwnProperty.call(all, ref));
        for (const ref of gone) delete all[ref];
        if (gone.length) await DataStore.set(KEYS, all, keyStore());
        return stateOf(all);
    },

    async reveal(ref) {
        const all = await stored();
        return Object.prototype.hasOwnProperty.call(all, ref) ? all[ref] : undefined;
    }
};

const SAID = {
    system: "kept by Discord's background process, encrypted by the system's keychain",
    basic: "kept by Discord's background process, in a file obscured with Chromium's fixed password: this Linux has no keyring",
    none: "kept by Discord's background process, in a file as they are: this system offers no encryption",
    browser: "kept in this browser's storage for discord.com, out of Vencord's settings"
};

/**
 * Picks the vault and moves into it whatever keys the settings still hold. If
 * anything goes wrong on the way, the keys stay in the settings and are read
 * from there, as before: a key that could not be moved must not be lost.
 */
export const setUpKeys = () => settlingKeys(choose());

async function choose() {
    const vault = nativeVault() ?? (onDesktop() ? undefined : browserVault);

    if (!vault) {
        record("info", "keys", "kept in the settings until Discord restarts: its background process is from before the key store");
        return;
    }

    try {
        useVault(vault);
        await refreshKeys();
        const moved = await moveKeysToVault();
        record("info", "keys", `${SAID[protection()]}${moved ? `; ${moved} moved out of the settings` : ""}`);
    } catch (e) {
        useVault(undefined);
        record("error", "keys", "could not open the key store, so the keys stay in the settings", String(e));
    }
}
