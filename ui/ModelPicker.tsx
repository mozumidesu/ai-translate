/*
 * AI Translate — the model chooser, one per provider slot.
 *
 * Providers retire models without warning, so the list comes from the provider
 * itself and the suggested one is starred rather than typed from memory.
 *
 * The same request answers two questions, which is why it is made here and
 * not twice: which models this key can reach, and whether the provider takes
 * the key at all. It is made when the key is finished rather than while it is
 * being typed, so a pasted key costs one request and a typed one costs one
 * request, not one per letter.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Margins } from "@utils/margins";
import { SearchableSelect, TextInput, useEffect, useRef, useState } from "@webpack/common";

import { t } from "../core/locales";
import { FREE_MODELS, KeyVerdict } from "../core/providers";
import { checkKey, hasKey, modelOf, Slot } from "../core/slots";

/** Preferred models per provider, best first. Missing ones fall through. */
const PREFERRED: Record<string, string[]> = {
    // Same free limits for both on Groq, and the larger one is far better
    // at nuance — word senses, tone, case endings.
    groq: ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
    gemini: ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-2.5-flash"],
    anthropic: ["claude-haiku-4-5", "claude-3-5-haiku-latest"],
    // Both free. 4.5 answers in a second or two; 4.7 is the better model, but
    // on the free tier it is often "overloaded" and otherwise takes half a
    // minute or more, all of it with the message held back from sending.
    glm: ["glm-4.5-flash", "glm-4.7-flash"],
    // Other serves whatever its address does, so there is nothing to prefer.
    openai: []
};

/** The provider's own list, with the models it runs but does not list. */
const withUnlisted = (provider: string, models: string[]) =>
    [...new Set([...models, ...(FREE_MODELS[provider] ?? [])])].sort();

/** Small, fast models name themselves: flash, mini, lite, instant, 8b. */
const FAST_HINT = /(flash|mini|lite|instant|haiku|small|\b[478]b\b|20b)/i;

export function suggestModel(provider: string, listed: string[]) {
    const models = withUnlisted(provider, listed);

    for (const wanted of PREFERRED[provider] ?? [])
        if (models.includes(wanted)) return wanted;

    return models.find(m => FAST_HINT.test(m)) ?? models[0] ?? "";
}

type State = "noKey" | "loading" | "list" | "known" | "badKey" | "blocked" | "failed";

/**
 * What the provider said about the key, for whoever drew the field above.
 * "notAKey" is a "bad" that is said further, in red like it.
 */
export type Verdict = KeyVerdict | "notAKey";

export function ModelPicker({ slot, revision, onChoose, onVerdict, actions }: {
    slot: Slot;
    /** Bumped when the key or the address is finished, to ask again. */
    revision: number;
    onChoose(model: string): void;
    onVerdict(verdict: Verdict): void;
    /** The slot's own buttons, so one row of buttons is one row. */
    actions?: React.ReactNode;
}) {
    const keyed = hasKey(slot);
    const current = modelOf(slot);

    const [models, setModels] = useState<string[]>([]);
    const [state, setState] = useState<State>(keyed ? "loading" : "noKey");
    // Each provider slot has its own request; one slot must not cancel another.
    const request = useRef(0);

    async function load() {
        const mine = ++request.current;

        if (!keyed) {
            setModels([]);
            onVerdict("unknown");
            return setState("noKey");
        }

        setState("loading");

        const { verdict, notAKey, models: listed } = await checkKey(slot);
        const found = verdict === "ok" ? withUnlisted(slot.provider, listed) : [];

        // The slot or the key changed while this was in the air.
        if (mine !== request.current) return;

        // Only a refusal of the key itself is the key's fault. A timeout, a
        // rate limit or an outage say nothing about it, and a red line under
        // a key that is perfectly good is worse than no line at all.
        onVerdict(notAKey ? "notAKey" : verdict);

        if (found.length) {
            setModels(found);
            setState("list");

            // Nothing chosen yet, or the chosen one no longer exists.
            if (!current || !found.includes(current)) onChoose(suggestModel(slot.provider, found));
            return;
        }

        const known = FREE_MODELS[slot.provider] ?? [];
        setModels(known);
        setState(known.length ? "known" : verdict === "bad" ? "badKey" : verdict === "blocked" ? "blocked" : "failed");
    }

    useEffect(() => {
        setModels([]);
        setState(keyed ? "loading" : "noKey");
        if (keyed) void load();
        else onVerdict("unknown");

        // Invalidate pending responses on a provider/key change or slot removal.
        return () => { request.current++; };
    }, [slot.id, slot.provider, revision]);

    const recommended = suggestModel(slot.provider, models);
    const options = models.map(m => ({
        value: m,
        label: m === recommended ? `${m} ★` : m
    }));

    // A model chosen earlier stays selectable even when the list has moved on.
    if (current && !models.includes(current)) options.push({ value: current, label: current });

    // The starred one belongs at the top, the rest keep their order.
    options.sort((a, b) => (a.value === recommended ? -1 : b.value === recommended ? 1 : 0));

    const note = state === "loading" ? "model.loading"
        : state === "noKey" ? "model.needKey"
        : state === "known" ? "model.builtin"
            : state === "badKey" ? "model.failedKey"
                : state === "blocked" ? "model.blocked"
                    : state === "failed" ? "model.failed"
                        : "model.desc";

    return (
        <section>
            <Heading className={`${Margins.bottom8} vc-aitrans-label`} defaultColor={false}>{t("model.name")}</Heading>

            {!models.length
                ? <div className="vc-aitrans-model-input">
                    <TextInput
                        value={current}
                        placeholder={t("model.pick")}
                        onChange={onChoose}
                    />
                    {current && current === (PREFERRED[slot.provider] ?? [])[0] && (
                        <span role="img" aria-label={t("model.recommended")} title={t("model.recommended")}>★</span>
                    )}
                </div>
                : <SearchableSelect
                    options={options}
                    value={options.find(o => o.value === current)?.value}
                    placeholder={state === "loading" ? t("model.loading") : t("model.pick")}
                    maxVisibleItems={8}
                    closeOnSelect={true}
                    onChange={onChoose}
                />}

            <div className="vc-aitrans-model-status" role="status">
                <Paragraph className="vc-aitrans-quiet" defaultColor={false}>{t(note)}</Paragraph>
            </div>

            <div className="vc-aitrans-model-actions">
                <Button size="small" variant="secondary" disabled={state === "loading"} onClick={load}>
                    {t("model.refresh")}
                </Button>

                {actions}
            </div>
        </section>
    );
}
