/*
 * AI Translate — which providers this copy talks to, and in what order.
 *
 * One to ask and up to four to fall back on, each with its own key, its own
 * model and its own rate limits. The same provider may appear twice: two keys
 * from two accounts are two quotas, and nothing here ties them together.
 *
 * A key and a model are kept per provider inside the slot, so switching a
 * slot from one provider to another and back loses neither. Where the host
 * has a vault (vault.ts), the key is kept there instead, under the slot's id
 * and the provider, and never written into the settings.
 *
 * Settings written before any of this existed are still read: a copy that has
 * never been through the new page answers from provider, fallbackProvider and
 * the old per-provider keys, which is also what the browser build and the
 * tests hand over.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Bridge } from "./bridge";
import { config, set } from "./host";
import { t } from "./locales";
import { record, withoutKey } from "./log";
import { cleanAddress, cleanKey, KeyVerdict, keyVerdict, notAnApiKey, PROVIDER_IDS } from "./providers";
import { forgetKeys, hintOf, knownKeys, sameOrigin, saveKey, shownKey, vaultIn } from "./vault";

export const PROVIDERS = PROVIDER_IDS;

/** Other: any OpenAI-compatible address. Its id is the one saved settings already carry. */
export const OTHER = "openai";

/** A backup slot that is there but not in use. Only a backup may be one. */
export const NONE = "none";

/** "Groq (recommended)" is advice for the first choice, not part of the name. */
const withoutAdvice = (label: string) => label.replace(/\s*\(.*\)\s*$/, "");

/** How a provider reads in the list. A backup leaves the advice out. */
export const providerLabel = (id: string, first = false) =>
    first ? t(`provider.${id}`) : withoutAdvice(t(`provider.${id}`));

/** The host an address names, "openrouter.ai" for https://openrouter.ai/api/v1, or nothing. */
const hostOf = (address: string) =>
    /^[a-z][\w+.-]*:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]+)/i.exec(cleanAddress(address))?.[1].toLowerCase() ?? "";

/**
 * What a provider is called inside a sentence: "No API key set for Groq". Other
 * is called by the host of its address, "openrouter.ai did not accept this
 * key": the word Other names nobody, and two slots can each have one.
 */
export const providerName = (id: string, address = "", say = t) =>
    (id === OTHER && hostOf(address)) || withoutAdvice(say(`provider.${id}`));

/** The line over a slot's key: "API key — Groq", "API key — Other". */
export const keyHeading = (id: string) => `${t("apiKey.name")} — ${providerLabel(id)}`;

/** One to ask and four behind it. Past that a message would wait all day. */
export const MOST_SLOTS = 5;

/**
 * Whether the backup at `at` of `count` slots may be taken away. The one backup
 * the page always shows is switched off by choosing None, not removed: a minus
 * there would only take the whole block away, and with it the way to ask for a
 * backup. From two backups on, the extra ones are the ones to remove.
 */
export const canRemove = (count: number, at: number) => at > 0 && count > 2;

export interface Slot {
    /** Stable across reordering, because the rate limits are counted by it. */
    id: string;
    provider: string;
    keys: Record<string, string>;
    models: Record<string, string>;
    /** Other has an address, and it is this slot's own. */
    baseUrls?: Record<string, string>;
}

/** Cleaned where read as well as where saved, so a key saved before the cleaning is cleaned too. */
export const keyOf = (slot: Slot) => cleanKey(slot.keys?.[slot.provider]);
export const modelOf = (slot: Slot) => slot.models?.[slot.provider] ?? "";
export const baseUrlOf = (slot: Slot) => cleanAddress(slot.baseUrls?.[slot.provider]);

/** A slot's provider as a sentence names it. */
export const slotName = (slot: Slot) => providerName(slot.provider, baseUrlOf(slot));

const cleaned = <T>(values: Record<string, T> | undefined, clean: (value: T) => string) =>
    values && Object.fromEntries(Object.entries(values).map(([id, value]) => [id, clean(value)]));

/** Every key and address of a slot, as saved: what a paste brought along is gone. */
export const cleanSlot = (slot: Slot): Slot => ({
    ...slot,
    keys: cleaned(slot.keys, cleanKey) ?? {},
    ...(slot.baseUrls ? { baseUrls: cleaned(slot.baseUrls, cleanAddress) } : {})
});

// --- where a slot's key is: in the slot itself, or in the host's vault (vault.ts) ---

/** What names a slot's key for its provider in a vault. The slot's id is stable across reordering. */
export const keyRef = (slot: Slot) => `${slot.id}:${slot.provider}`;

const savedFor = (slot: Slot) => knownKeys()[keyRef(slot)];

/** The opaque, process-local tag known for a vault key, not its display hint. */
export const keyRevision = (slot: Slot) => vaultIn() ? savedFor(slot)?.credential : undefined;

/**
 * Whether the slot has a key for its provider. In a vault, Other's key counts
 * only for an address on the server it was saved with, since that is the only
 * place the vault will send it.
 */
export function hasKey(slot: Slot) {
    if (!vaultIn()) return !!keyOf(slot);

    const saved = savedFor(slot);
    return !!saved && saved.provider === slot.provider
        && (slot.provider !== OTHER || sameOrigin(saved.baseUrl, baseUrlOf(slot)));
}

/** The saved key's last four characters, to show beside it, or nothing. */
export const keyHint = (slot: Slot) => (vaultIn() ? savedFor(slot)?.hint ?? "" : hintOf(keyOf(slot)));

/**
 * The slot's key in full, for the eye beside the field: from the slot where
 * there is no vault, otherwise as the vault hands it over, which on the
 * desktop is only once the person said yes. Nothing when it will not.
 */
export async function keyToShow(slot: Slot): Promise<string> {
    if (!vaultIn()) return keyOf(slot);
    if (!hasKey(slot)) return "";
    return cleanKey(await shownKey(keyRef(slot)));
}

/** Other's key saved for another server than the address now in the slot: that server, or nothing. */
export function keySavedElsewhere(slot: Slot) {
    if (!vaultIn() || slot.provider !== OTHER) return "";

    const saved = savedFor(slot);
    return saved && !sameOrigin(saved.baseUrl, baseUrlOf(slot)) ? hostOf(saved.baseUrl) || saved.baseUrl : "";
}

/** How a request names its key: by reference to a vault, or the key itself where there is none. */
export const keyPayload = (slot: Slot): { keyRef: string; } | { apiKey: string; } =>
    (vaultIn() ? { keyRef: keyRef(slot) } : { apiKey: keyOf(slot) });

/** Other's key is bound to its address, so it waits for one. */
export const keyNeedsAddress = (slot: Slot) => !!vaultIn() && slot.provider === OTHER && !baseUrlOf(slot);

/** Saves a key for the slot's provider, and hands back the slot as the settings should now hold it. */
export async function storeKey(slot: Slot, key: string): Promise<Slot> {
    const clean = cleanKey(key);
    if (!vaultIn()) return { ...slot, keys: { ...slot.keys, [slot.provider]: clean } };

    await saveKey(keyRef(slot), slot.provider, clean, slot.provider === OTHER ? baseUrlOf(slot) : "");
    return { ...slot, keys: {} };
}

/** Takes the slot's key for its provider away. */
export async function dropKey(slot: Slot): Promise<Slot> {
    if (!vaultIn()) {
        const { [slot.provider]: _, ...keys } = slot.keys ?? {};
        return { ...slot, keys };
    }

    await forgetKeys([keyRef(slot)]);
    return { ...slot, keys: {} };
}

/** Forgets the keys of slots that are gone, so a removed backup takes its key with it. */
export async function pruneKeys(slots: Slot[]) {
    const ids = new Set(slots.map(slot => slot.id));
    const gone = Object.keys(knownKeys()).filter(ref => !ids.has(ref.slice(0, ref.lastIndexOf(":"))));
    if (gone.length) await forgetKeys(gone);
}

/**
 * Moves every key the settings still hold into the vault, and only once all of
 * them are there, takes them out of the settings: the slots' own, and those of
 * the layout from before the list. A key from before the list for a provider
 * no slot stands for is kept with the first slot, which finds it again when
 * that provider is chosen there. Other's key with no address has nowhere it
 * could ever go and is left behind. Answers how many keys moved.
 */
export async function moveKeysToVault() {
    if (!vaultIn()) return 0;

    const c = config() as any;
    const slots = readSlots();
    const moves: [string, string, string, string][] = [];

    for (const slot of slots) {
        for (const [provider, typed] of Object.entries(slot.keys ?? {})) {
            const key = cleanKey(typed);
            const address = provider === OTHER ? cleanAddress(slot.baseUrls?.[provider]) : "";
            if (key && PROVIDERS.includes(provider) && (provider !== OTHER || address))
                moves.push([`${slot.id}:${provider}`, provider, key, address]);
        }
    }

    for (const provider of PROVIDERS) {
        const key = cleanKey(c[`${provider}ApiKey`]);
        const ref = `${slots[0].id}:${provider}`;
        const address = provider === OTHER ? cleanAddress(c.baseUrl) : "";
        if (key && !moves.some(([was]) => was === ref) && (provider !== OTHER || address))
            moves.push([ref, provider, key, address]);
    }

    const held = slots.some(slot => Object.values(slot.keys ?? {}).some(key => cleanKey(key)))
        || PROVIDERS.some(provider => c[`${provider}ApiKey`]) || !!c.apiKey;
    if (!held) return 0;

    for (const move of moves) await saveKey(...move);

    // Written back without keys, which writeSlots leaves out wherever a vault is.
    writeSlots(slots);
    for (const provider of PROVIDERS) if (c[`${provider}ApiKey`]) set(`${provider}ApiKey`, "");
    if (c.apiKey) set("apiKey", "");

    return moves.length;
}

/** Set up enough to be asked: something to send, and something to send it to. */
export const isReady = (slot: Slot) => hasKey(slot) && !!modelOf(slot);

/** Short, and only ever compared with itself. */
const newId = () => Math.random().toString(36).slice(2, 10);

export const emptySlot = (provider: string): Slot =>
    ({ id: newId(), provider, keys: {}, models: {} });

function asSlot(raw: any): Slot | null {
    if (!raw || typeof raw !== "object") return null;
    if (raw.provider !== NONE && !PROVIDERS.includes(raw.provider)) return null;

    return {
        id: typeof raw.id === "string" && raw.id ? raw.id : newId(),
        provider: raw.provider,
        keys: raw.keys && typeof raw.keys === "object" ? raw.keys : {},
        models: raw.models && typeof raw.models === "object" ? raw.models : {},
        baseUrls: raw.baseUrls && typeof raw.baseUrls === "object" ? raw.baseUrls : undefined
    };
}

/** What a copy from before the list looks like, read as a list of one or two. */
function fromOldSettings(): Slot[] {
    const c = config() as any;
    const made = (provider: string): Slot => {
        const key = String(c[`${provider}ApiKey`] ?? "");

        return {
            id: provider,
            provider,
            keys: { [provider]: key },
            // The model these carried was a default rather than a choice, and
            // with no key it was never checked against anything. Showing it
            // would say the provider is set up when nothing has been asked.
            models: { [provider]: key ? String(c[`${provider}Model`] ?? "") : "" },
            baseUrls: { [provider]: String(c.baseUrl ?? "") }
        };
    };

    const first = PROVIDERS.includes(c.provider) ? c.provider : PROVIDERS[0];
    const slots = [made(first)];

    // The page shows a backup from the start, with nothing chosen in it until
    // somebody chooses. An empty one costs nothing and says what is possible.
    const backup = c.fallbackProvider;
    slots.push(PROVIDERS.includes(backup) && backup !== first
        ? made(backup)
        : { id: "backup", provider: NONE, keys: {}, models: {} });

    return slots;
}

export function readSlots(): Slot[] {
    try {
        const raw = JSON.parse(String(config().providerSlots || "[]"));
        if (Array.isArray(raw)) {
            const slots = raw.map(asSlot).filter((s): s is Slot => s !== null);
            if (slots.length) return slots.slice(0, MOST_SLOTS);
        }
    } catch {
        // Written by a newer version, or by hand. The old fields still answer.
    }

    return fromOldSettings();
}

/** Saves the slots cleaned, and hands them back so the page shows what was saved. */
export function writeSlots(slots: Slot[]) {
    // With a vault, no key is ever written into the settings.
    const clean = slots.slice(0, MOST_SLOTS).map(cleanSlot).map(slot => (vaultIn() ? { ...slot, keys: {} } : slot));
    set("providerSlots", JSON.stringify(clean));
    return clean;
}

/** How a verdict reads in the log. */
const SAID: Record<KeyVerdict, string> = {
    ok: "key accepted",
    bad: "key refused",
    blocked: "network or region refused, key not checked",
    unknown: "nothing said about the key"
};

/** A "bad" that Z.ai says further: it did not take the value for an API key at all. */
const NOT_A_KEY = "key refused, the value was not taken for an API key: copy the whole Standard API Key from z.ai, API Keys";

export interface KeyCheck {
    verdict: KeyVerdict;
    /** Only with a "bad": the provider did not take the value for a key at all. */
    notAKey: boolean;
    status: number;
    models: string[];
}

/**
 * Asks the provider for its models, which is also its verdict on the key, and
 * writes both down: a key that "did not take" is otherwise reported from
 * memory, without the one line that says why.
 */
export async function checkKey(slot: Slot): Promise<KeyCheck> {
    // Empty where a vault holds the key: what comes back from there has it taken out already.
    const apiKey = keyOf(slot);
    let status = -1;
    let models: string[] = [];
    let data = "";
    let route: string | undefined;

    try {
        ({ status, models, data, route } = await Bridge.listAiModels(JSON.stringify({
            provider: slot.provider, ...keyPayload(slot), baseUrl: baseUrlOf(slot)
        })));
    } catch (e) {
        // An answer that never arrives is a failure like any other.
        data = String(e);
    }

    const verdict = keyVerdict(status, data);
    const notAKey = verdict === "bad" && notAnApiKey(slot.provider, status, data);
    record(
        verdict === "ok" ? "info" : "error",
        "key check",
        `${slot.provider} answered ${status}: ${notAKey ? NOT_A_KEY : SAID[verdict]}${verdict === "ok" ? `, ${models.length} models` : ""}${route ? `, via ${route}` : ""}`,
        verdict === "ok" ? undefined : withoutKey(data, apiKey)
    );

    return { verdict, notAKey, status, models };
}
