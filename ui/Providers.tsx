/*
 * AI Translate — the providers this copy talks to, in order.
 *
 * One to ask and up to four behind it. Each is its own slot with its own key
 * and its own model, so the same provider can stand in two of them with two
 * keys from two accounts, and the two know nothing about each other.
 *
 * Drawn here rather than as rows of Vencord settings because a row knows only
 * its own name: with the key under the provider's name there could be one key
 * per provider in the whole plugin, and the backup's key appeared under the
 * first provider's heading because that is where the row lived.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { classNameFactory } from "@utils/css";
import { Margins } from "@utils/margins";
import { SearchableSelect, TextInput, useEffect, useState } from "@webpack/common";

import { t } from "../core/locales";
import {
    baseUrlOf, canRemove, dropKey, emptySlot, hasKey, keyHeading, keyHint, keyNeedsAddress, keyRef, keySavedElsewhere, keyToShow, modelOf,
    MOST_SLOTS, NONE, OTHER, pruneKeys, PROVIDERS, providerLabel, readSlots, Slot, slotName, storeKey, writeSlots
} from "../core/slots";
import { refreshKeys } from "../core/vault";
import { ModelPicker, Verdict } from "./ModelPicker";

const cl = classNameFactory("vc-aitrans-");

/** Shown beside the key, so a key, pasted or saved, can be read back. */
const EyeIcon = ({ off }: { off: boolean; }) => (
    <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden="true">
        <path
            fill="currentColor"
            d="M12 5C7 5 2.7 8.1 1 12c1.7 3.9 6 7 11 7s9.3-3.1 11-7c-1.7-3.9-6-7-11-7Zm0 12a5 5 0 1 1 0-10 5 5 0 0 1 0 10Zm0-8a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"
        />
        {off && <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M4 4 20 20" />}
    </svg>
);

/** A cross with no text of its own: its name is the aria-label. */
const CrossIcon = () => (
    <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden="true">
        <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M6 6 18 18M18 6 6 18" />
    </svg>
);

export function Providers() {
    const [slots, setSlots] = useState(readSlots);
    const [opened, setOpened] = useState<Record<string, boolean>>({});
    /** Bumped when a key or an address is finished, to ask the provider again. */
    const [revisions, setRevisions] = useState<Record<string, number>>({});
    const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
    /** Which keys are being read back. Hidden again as soon as the page closes. */
    const [shown, setShown] = useState<Record<string, boolean>>({});
    /**
     * A key being typed or pasted, until the field is left. A saved key is not
     * put back into the field: it shows its last four characters, until the
     * eye asks for the rest.
     */
    const [drafts, setDrafts] = useState<Record<string, string>>({});
    /**
     * Saved keys the eye was let to show, by keyRef. On the desktop the key
     * store asks the person first. Gone when hidden again or the page closes.
     */
    const [revealed, setRevealed] = useState<Record<string, string>>({});
    /** Redrawn once the key store has said what it holds. */
    const [, setKnown] = useState(0);

    useEffect(() => {
        refreshKeys().then(() => setKnown(n => n + 1), () => undefined);
    }, []);

    const save = (next: Slot[]) => {
        setSlots(writeSlots(next));
        void pruneKeys(next).then(() => setKnown(n => n + 1), () => undefined);
    };

    /** The slot as the settings hold it now, after a wait for the key store. */
    const replace = (id: string, made: Slot) =>
        save(readSlots().map(slot => (slot.id === id ? { ...slot, keys: made.keys } : slot)));

    /** Saves the typed key once the field is left. Other's waits for its address, which it is bound to. */
    const commit = async (slot: Slot) => {
        const typed = drafts[slot.id] ?? "";
        if (!typed.trim() || keyNeedsAddress(slot)) return;

        const unchanged = typed.trim() === revealed[keyRef(slot)];
        const made = unchanged ? undefined : await storeKey(slot, typed);
        setDrafts(({ [slot.id]: _, ...rest }) => rest);
        if (!made) return;
        forgetShown(slot);
        replace(slot.id, made);
        bump(slot.id);
    };

    const remove = async (slot: Slot) => {
        forgetShown(slot);
        replace(slot.id, await dropKey(slot));
        bump(slot.id);
    };

    const forgetShown = (slot: Slot) =>
        setRevealed(({ [keyRef(slot)]: _, ...rest }) => rest);

    /** The eye: a key being typed is simply shown; a saved one is asked of where it is kept. */
    const eye = async (slot: Slot) => {
        if (shown[slot.id]) {
            forgetShown(slot);
            setShown(was => ({ ...was, [slot.id]: false }));
            return;
        }

        if (!drafts[slot.id] && hasKey(slot)) {
            const key = await keyToShow(slot).catch(() => "");
            if (!key) return;
            setRevealed(was => ({ ...was, [keyRef(slot)]: key }));
        }
        setShown(was => ({ ...was, [slot.id]: true }));
    };

    const change = (at: number, make: (slot: Slot) => Slot) =>
        save(slots.map((slot, i) => (i === at ? make(slot) : slot)));

    const bump = (id: string) =>
        setRevisions(was => ({ ...was, [id]: (was[id] ?? 0) + 1 }));

    const verdict = (id: string, said: Verdict) =>
        setVerdicts(was => (was[id] === said ? was : { ...was, [id]: said }));

    /** The slot's own two buttons, which stand at the end of the row of them. */
    const actions = (at: number) => (
        <>
            {canRemove(slots.length, at) && (
                <Button
                    className={cl("slot-sign")}
                    size="small"
                    variant="secondary"
                    aria-label={t("fallback.remove")}
                    onClick={() => save(slots.filter((_, i) => i !== at))}
                >
                    &minus;
                </Button>
            )}
        </>
    );

    return (
        <section>
            {slots.map((slot, at) => {
                const first = at === 0;
                const options = [
                    ...(first ? [] : [{ value: NONE, label: t("fallback.none") }]),
                    ...PROVIDERS.map(id => ({ value: id, label: providerLabel(id, first) }))
                ];

                const fields = (
                    <div className={cl("slot")}>
                        <div className={cl("slot-provider")}>
                            <Heading className={`${Margins.bottom8} vc-aitrans-label`} defaultColor={false}>
                                {t("provider.name")}
                            </Heading>

                            <SearchableSelect
                                options={options}
                                value={options.find(o => o.value === slot.provider)?.value}
                                maxVisibleItems={6}
                                closeOnSelect={true}
                                onChange={(value: string) => change(at, s => ({ ...s, provider: value }))}
                            />

                            {first && (
                                <Paragraph className="vc-aitrans-quiet" defaultColor={false}>
                                    {t("provider.desc")}
                                </Paragraph>
                            )}
                        </div>

                        {slot.provider !== NONE && (
                            <>
                                <div className={cl("slot-model")}>
                                    <ModelPicker
                                        slot={slot}
                                        revision={revisions[slot.id] ?? 0}
                                        onChoose={model => change(at, s =>
                                            ({ ...s, models: { ...s.models, [s.provider]: model } }))}
                                        onVerdict={said => verdict(slot.id, said)}
                                        actions={actions(at)}
                                    />
                                </div>
                                <div className={cl("slot-credentials")}>
                                    <Heading className={`${Margins.top16} ${Margins.bottom8} vc-aitrans-label`} defaultColor={false}>
                                        {keyHeading(slot.provider)}
                                    </Heading>

                                    {/* The key is saved and the provider asked when the field is
                                        left, not while it is being filled: one request for a key
                                        however it arrives. Moving to the eye is not leaving. */}
                                    <div
                                        className={cl("key-row")}
                                        onBlur={(e: React.FocusEvent<HTMLDivElement>) => {
                                            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) void commit(slot);
                                        }}
                                    >
                                        <TextInput
                                            type={shown[slot.id] ? "text" : "password"}
                                            value={drafts[slot.id] ?? (shown[slot.id] ? revealed[keyRef(slot)] : undefined) ?? ""}
                                            placeholder={hasKey(slot)
                                                ? t("apiKey.saved", { end: `••••${keyHint(slot)}` })
                                                : t("apiKey.desc")}
                                            onChange={(value: string) => setDrafts(was => ({ ...was, [slot.id]: value }))}
                                        />
                                        <Button
                                            size="small"
                                            variant="secondary"
                                            aria-label={t(shown[slot.id] ? "apiKey.hide" : "apiKey.show")}
                                            onClick={() => void eye(slot)}
                                        >
                                            <EyeIcon off={!!shown[slot.id]} />
                                        </Button>
                                        {hasKey(slot) && !drafts[slot.id] && (
                                            <Button
                                                size="small"
                                                variant="secondary"
                                                aria-label={t("apiKey.remove")}
                                                onClick={() => void remove(slot)}
                                            >
                                                <CrossIcon />
                                            </Button>
                                        )}
                                    </div>

                                    {!!keySavedElsewhere(slot) && !drafts[slot.id] && (
                                        <Paragraph className="vc-aitrans-quiet" defaultColor={false}>
                                            {t("apiKey.elsewhere", { host: keySavedElsewhere(slot) })}
                                        </Paragraph>
                                    )}

                                    {(verdicts[slot.id] === "bad" || verdicts[slot.id] === "notAKey") && (
                                        <Paragraph className={cl("warning")} defaultColor={false}>
                                            {t(verdicts[slot.id] === "notAKey" ? "apiKey.notAKey" : "apiKey.bad", { provider: slotName(slot) })}
                                        </Paragraph>
                                    )}

                                    {/* Not the key's fault, so not in red. */}
                                    {verdicts[slot.id] === "blocked" && (
                                        <Paragraph className="vc-aitrans-quiet" defaultColor={false}>
                                            {t("apiKey.blocked", { provider: slotName(slot) })}
                                        </Paragraph>
                                    )}

                                    {slot.provider === OTHER && (
                                        <>
                                            <Heading className={`${Margins.top16} ${Margins.bottom8} vc-aitrans-label`} defaultColor={false}>
                                                {t("baseUrl.name")}
                                            </Heading>
                                            {/* A key typed before the address was waiting for it. */}
                                            <div onBlur={() => (drafts[slot.id] ? void commit(slot) : bump(slot.id))}>
                                                <TextInput
                                                    value={baseUrlOf(slot)}
                                                    onChange={(value: string) => change(at, s =>
                                                        ({ ...s, baseUrls: { ...s.baseUrls, [s.provider]: value } }))}
                                                />
                                            </div>
                                            {/* Under the field rather than in it, where typing would hide
                                                the one line that says what Other takes. */}
                                            <Paragraph className="vc-aitrans-quiet" defaultColor={false}>
                                                {t("baseUrl.desc")}
                                            </Paragraph>
                                        </>
                                    )}
                                </div>
                            </>
                        )}

                        {slot.provider === NONE && (!first || slots.length < MOST_SLOTS) && (
                            <div className={cl("slot-actions")}>{actions(at)}</div>
                        )}
                    </div>
                );
                if (first) return <div key={slot.id} className={cl("provider-primary")}>{fields}</div>;

                const open = opened[slot.id] ?? false;
                const tag = slot.provider === NONE ? t("fallback.none") : slotName(slot);
                return <details key={slot.id} className={cl("provider-backup")} open={open} onToggle={event => {
                    const next = event.currentTarget.open;
                    setOpened(last => last[slot.id] === next ? last : { ...last, [slot.id]: next });
                }}>
                    <summary>
                        <span className={cl("backup-index")} aria-hidden="true">{at}</span>
                        <span className={cl("backup-heading")}>
                            <strong>{tag}</strong>
                            <small>{t("fallback.numbered", { number: at })}{modelOf(slot) ? <> · <bdi>{modelOf(slot)}</bdi></> : null}</small>
                        </span>
                        <span className={cl("backup-chevron")} aria-hidden="true">›</span>
                    </summary>
                    {fields}
                </details>;
            })}
            {slots.length < MOST_SLOTS && (
                <button type="button" className={cl("settings-add-provider")} onClick={() => {
                    const added = emptySlot(NONE);
                    setOpened(last => ({ ...last, [added.id]: true }));
                    save([...slots, added]);
                }}>＋ {t("fallback.add")}</button>
            )}
            <Paragraph className={cl("quiet")} defaultColor={false}>{t("fallback.desc")}</Paragraph>
        </section>
    );
}
