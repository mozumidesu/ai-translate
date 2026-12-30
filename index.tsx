/*
 * AI Translate — the plugin as Vencord sees it.
 *
 * Translates outgoing messages before they are sent and incoming ones on
 * demand, switched on per chat. The translation itself is in translate.ts;
 * what is here is the chat bar button, the block under a message, the right
 * click menu and the plugin's own definition.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";
// Before anything else in the plugin: whatever loads next can then ask the
// host for settings without checking whether there is one yet.
import "./vencord-host";

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { MessageObject } from "@api/MessageEvents";
import { classNameFactory } from "@utils/css";
import definePlugin, { IconComponent } from "@utils/types";
import { Message } from "@vencord/discord-types";
import { ChannelStore, Menu, MessageActions, MessageStore, Parser, useEffect, useState, UserStore } from "@webpack/common";

import { SettingsHeader } from "./ui/Feedback";
import { keepPieces, literalBackslashes } from "./core/keep";
import { LANGUAGES } from "./core/languages";
import { currentLocale, shapeLanguageName, t } from "./core/locales";
import { openAiTranslateModal } from "./ui/modal";
import { isChannelEnabled, toggleChannel } from "./core/chats";
import { setUpKeys } from "./keystore";
import { expectSend, forgetSent, onLinkChange, originalOf, sentEdited, unwatchSends, watchSends } from "./sent-link";
import { migrateSettings, settings } from "./settings";
import { changedWords, keepCorrection, looksLikeOwnAttempt, Part, sameMessage, splitCorrection } from "./core/learn";
import { belowToTranslate, CANCELLED, collectContext, explanationIdentity, translationIdentity, isJustAName, isNotWorthTranslating, notify, scriptShare, translate, translateBatch, TranslationResult, wasCancelled } from "./core/translate";
import { cancelUpdateCheck, scheduleUpdateCheck } from "./updater";

const cl = classNameFactory("vc-aitrans-");

// --- chat bar button ---

const TranslateIcon: IconComponent = ({ height = 20, width = 20, className }) => (
    <svg viewBox="0 96 960 960" height={height} width={width} className={className}>
        <path fill="currentColor" d="m475 976 181-480h82l186 480h-87l-41-126H604l-47 126h-82Zm151-196h142l-70-194h-2l-70 194Zm-466 76-55-55 204-204q-38-44-67.5-88.5T190 416h87q17 33 37.5 62.5T361 539q45-47 75-97.5T487 336H40v-80h280v-80h80v80h280v80H567q-22 69-58.5 135.5T419 598l98 99-30 81-127-122-200 200Z" />
    </svg>
);

const ExplainIcon: IconComponent = ({ height = 20, width = 20, className }) => (
    <svg viewBox="0 0 24 24" height={height} width={width} className={className}>
        <path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 17h-2v-2h2v2Zm2.07-7.75-.9.92C13.45 12.9 13 13.5 13 15h-2v-.5c0-1.1.45-2.1 1.17-2.83l1.24-1.26A2 2 0 1 0 10 9H8a4 4 0 1 1 8 0c0 .88-.36 1.68-.93 2.25Z" />
    </svg>
);

/* Nothing was translated and nothing was explained, so neither of the two
   above says what this is: a message that has been looked over. */
const CorrectIcon: IconComponent = ({ height = 20, width = 20, className }) => (
    <svg viewBox="0 0 24 24" height={height} width={width} className={className}>
        <path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-2 15-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9Z" />
    </svg>
);

const AiTranslateChatBarIcon: ChatBarButtonFactory = ({ channel, isAnyChat }) => {
    const { mode, enabledChannels } = settings.use(["mode", "enabledChannels"]);

    // isAnyChat rather than isMainChat, so the button also appears in the
    // side panel: voice channel chat, threads and the DM popout.
    if (!isAnyChat) return null;

    const active = mode === "always" || enabledChannels.split(",").includes(channel.id);

    return (
        <ChatBarButton
            tooltip={mode === "always" ? t("button.always") : `${active ? t("button.on") : t("button.off")} · ${t("button.hint")}`}
            onClick={e => {
                // The icon colour already reports the state, so toggling stays silent.
                if (e.shiftKey) return void toggleChannel(channel.id);
                openAiTranslateModal(channel.id);
            }}
            onContextMenu={() => void toggleChannel(channel.id)}
            buttonProps={{ "aria-haspopup": "dialog" }}
        >
            <TranslateIcon className={cl({ "active": active, "chat-button": true })} />
        </ChatBarButton>
    );
};

// --- message accessory ---

interface Shown extends TranslationResult {
    /** Effective source text this result (or edit notice) belongs to. */
    content: string;
    stale?: boolean;
    /** An explanation rather than a translation, so it is labelled differently. */
    explained?: boolean;
}

/** One message may have accessories in more than one view. */
const translationListeners = new Map<string, Set<() => void>>();
const tellAccessories = (id: string) => translationListeners.get(id)?.forEach(tell => tell());

function hideUnderMessage(id: string) {
    shownTranslations.delete(id);
    tellAccessories(id);
}

/**
 * What is shown under each message. Kept here as well as in the accessory's own
 * state, because the message list is rebuilt as it scrolls: an answer that
 * arrived while the message was off screen is still there when it comes back.
 */
const shownTranslations = new Map<string, Shown>();

/** Past this many the oldest is forgotten, one at a time: a batch fills it fast. */
const SHOWN_MOST = 200;

function showUnderMessage(id: string, result: Omit<Shown, "content">, content: string) {
    const value: Shown = { ...result, content };
    shownTranslations.delete(id);
    if (shownTranslations.size >= SHOWN_MOST) shownTranslations.delete(shownTranslations.keys().next().value!);
    shownTranslations.set(id, value);
    tellAccessories(id);
}

/** AI Learn results displayed only for explicit, message-ID-backed requests. */
interface Fixed {
    parts: Part[];
    why: string;
}

const correctionListeners = new Set<() => void>();

/**
 * Discord's message box carries a quote on by itself: inside one, every new
 * line arrives with "> " already on it. The writer typed the marker once, so
 * the echo of what they wrote shows it once.
 *
 * What comes back here is also the raw text Discord hands over, where an
 * @name has already become <@1474833983115231355>. The echo goes through
 * Parser for that reason, the same way the translation above it does. Parser
 * drops a backslash in front of a mark, so those are put back first: the
 * echo is what was typed, \markers\ included.
 */
function asTyped(original: string) {
    let quoting = false;

    return original.split("\n").map(line => {
        const marker = line.match(/^\s*>{1,3}\s?/)?.[0];
        if (!marker) {
            quoting = false;
            return line;
        }

        const shown = quoting ? line.slice(marker.length) : line;
        quoting = true;
        return shown;
    }).join("\n");
}

function TranslationAccessory({ message }: { message: Message; }) {
    const [, redraw] = useState(0);
    // The setting can change while the message stays mounted in the list.
    const { showOriginal } = settings.use(["showOriginal"]);
    // Read by the current message id, not the previous recycled accessory.
    const content = getMessageContent(message);
    const translation = content ? shownTranslations.get(message.id) : undefined;
    const stale = translation && (translation.stale || translation.content !== content);
    useEffect(() => {
        const stored = currentMessage(message.channel_id, message.id);
        invalidateTranslation(message.id, stored ? getMessageContent(stored) : content);
    }, [message.id, message.channel_id, content]);

    // Discord gives one accessory to another message as the list scrolls. With
    // no dependency here, the setter stayed registered under whichever message
    // the accessory was first built for, and the translation of the new one had
    // nowhere to go: nothing appeared and nothing said why. Changing channel
    // rebuilt the list, and then it worked again.
    useEffect(() => {
        const tell = () => redraw(n => n + 1);
        const listening = translationListeners.get(message.id) ?? new Set<() => void>();
        translationListeners.set(message.id, listening.add(tell));
        // A result may have arrived between rendering and subscribing.
        tell();
        return () => {
            listening.delete(tell);
            if (!listening.size && translationListeners.get(message.id) === listening)
                translationListeners.delete(message.id);
        };
    }, [message.id]);

    // A manual correction may arrive after the accessory is already on screen.
    const [, lookAgain] = useState(0);
    useEffect(() => {
        const tell = () => lookAgain(n => n + 1);
        correctionListeners.add(tell);
        return () => void correctionListeners.delete(tell);
    }, []);

    // The link to a sent message can arrive after the message is on screen.
    const [, relink] = useState(0);
    useEffect(() => onLinkChange(message.id, () => relink(n => n + 1)), [message.id]);

    const me = UserStore.getCurrentUser()?.id;
    const isOwn = message.author?.id === me;
    // Only what sent-link.ts tied to this message's id; never matched by text.
    const original = isOwn && showOriginal ? originalOf(message, me) : undefined;
    const corrected = isOwn ? manualCorrection(message) : undefined;

    if (!translation && !corrected && !original) return null;

    return (
        <span className={cl("accessory")}>
            {translation?.explained && !stale
                ? <ExplainIcon width={16} height={16} className={cl("accessory-icon")} />
                : !translation && corrected
                    ? <CorrectIcon width={16} height={16} className={cl("accessory-icon")} />
                    : <TranslateIcon width={16} height={16} className={cl("accessory-icon")} />}
            {stale
                ? <>{t("message.edited")} <button className={cl("dismiss")} onClick={() => hideUnderMessage(message.id)}>{t("message.hide")}</button></>
                : translation
                ? <>
                    {Parser.parse(translation.text)}
                    <span className={cl("note")}>
                        {!translation.explained && translation.sourceLanguage
                            ? `${t("message.translatedFrom", { language: languageName(translation.sourceLanguage) })} — `
                            : ""}
                        <button className={cl("dismiss")} onClick={() => hideUnderMessage(message.id)}>{t("message.hide")}</button>
                    </span>
                </>
                : corrected
                    ? corrected.parts.length
                        ? <>
                            {t("message.native")}{" "}
                            {corrected.parts.map((part, at) => (
                                <span key={at} className={part.changed ? cl("fixed") : undefined}>
                                    {at ? " " : ""}{part.text}
                                </span>
                            ))}
                            {!!corrected.why && <span className={cl("note")}>{corrected.why}</span>}
                        </>
                        : <>{t("message.fine")}</>
                    : <>{t("message.youWrote")} {Parser.parse(literalBackslashes(asTyped(original!)))}</>}
        </span>
    );
}

/**
 * The name of a language belongs in the language the reader is using: "Arabic"
 * for an English interface, "арабский" for a Russian one. The system knows every
 * one of those names already, so nothing has to be translated by hand — it only
 * needs the language's standard code.
 */
function languageName(reported: string) {
    const said = reported.trim();

    // Newer answers give a code; older ones may still give an English name.
    const known = LANGUAGES.find(l =>
        l.code.toLowerCase() === said.toLowerCase() || l.value.toLowerCase() === said.toLowerCase());

    const code = known?.code ?? said;

    try {
        const display = new Intl.DisplayNames([currentLocale()], { type: "language" }).of(code);
        if (display && display.toLowerCase() !== code.toLowerCase())
            // The sentence around it decides the ending and the article.
            return shapeLanguageName(display);
    } catch {
        // An unknown code, or a build without the name tables.
    }

    return shapeLanguageName(known?.value ?? said);
}

function getMessageContent(message: Message) {
    return message.content || message.messageSnapshots?.[0]?.message.content || "";
}

interface ManualCorrectionTarget {
    id: string;
    channel: string;
    content: string;
}

const requestedCorrections = new Map<string, ManualCorrectionTarget>();
const manualCorrections = new Map<string, ManualCorrectionTarget & { fixed: Fixed }>();

function manualCorrection(message: Message) {
    const shown = manualCorrections.get(message.id);
    // As before, only the user's typed text has an AI Learn accessory.
    return shown && shown.channel === message.channel_id && shown.content === message.content ? shown.fixed : undefined;
}

function invalidateManualCorrection(id: string, content: string) {
    if (requestedCorrections.get(id)?.content !== content) requestedCorrections.delete(id);
    if (manualCorrections.get(id)?.content !== content && manualCorrections.delete(id)) {
        for (const tell of correctionListeners) tell();
    }
}

function manualCurrent(target: ManualCorrectionTarget) {
    if (requestedCorrections.get(target.id) !== target) return false;
    const now = currentMessage(target.channel, target.id);
    return !now || getMessageContent(now) === target.content;
}

function rememberManualCorrection(target: ManualCorrectionTarget, fixed: Fixed) {
    manualCorrections.delete(target.id);
    if (manualCorrections.size >= 100) manualCorrections.delete(manualCorrections.keys().next().value!);
    manualCorrections.set(target.id, { ...target, fixed });
    for (const tell of correctionListeners) tell();
}

interface UnderMessageRequest {
    content: string;
    explanationIdentity?: string;
    translationIdentity?: string;
    batch?: boolean;
    // An explicit click must still get an answer if the batch silently skips it.
    explicitSingle?: Message;
}

// Only one request per message snapshot and operation while work is pending.
const translatingMessages = new Map<string, UnderMessageRequest>();
const explainingMessages = new Map<string, UnderMessageRequest>();
// Single translations, explanations and batch items share the same result
// slot under a message. Only the current request may write to that slot.
const latestTranslation = new Map<string, UnderMessageRequest>();

// Discord may omit text from an embed-only update. Do not equate an
// absent store entry (e.g. off screen) with deletion.
function invalidateTranslation(id: string, content: string) {
    invalidateManualCorrection(id, content);
    const current = latestTranslation.get(id);
    const shown = shownTranslations.get(id);
    const changedRequest = !!current && current.content !== content;
    const changedShown = !!shown && shown.content !== content;
    if (changedRequest) latestTranslation.delete(id);
    for (const pending of [translatingMessages, explainingMessages]) {
        for (const [key, request] of pending) {
            if (key.startsWith(id + ":") && request.content !== content) pending.delete(key);
        }
    }
    if (!content) {
        // With just an attachment left, there is nothing to retranslate.
        if (shown) hideUnderMessage(id);
    } else if ((changedRequest && !shown) || changedShown) {
        showUnderMessage(id, { text: "", stale: true }, content);
    }
}

const pendingEmptyEdits = new Map<string, object>();

function forgetTranslation(id: string, removeDisplay = false) {
    requestedCorrections.delete(id);
    if (manualCorrections.delete(id)) for (const tell of correctionListeners) tell();
    pendingEmptyEdits.delete(id);
    latestTranslation.delete(id);
    for (const pending of [translatingMessages, explainingMessages])
        for (const key of pending.keys())
            if (key.startsWith(id + ":")) pending.delete(key);
    // MessageLogger can retain the deleted message on screen. Keep a finished
    // result (the map is bounded); never accept a result still in flight.
    // Its mlDeleted event, unlike the usual event, removes the retained row.
    if (removeDisplay || shownTranslations.get(id)?.stale) hideUnderMessage(id);
}

function sourceChanged(event: { message?: any }) {
    const message = event.message;
    if (!message?.id) return;
    const snapshots = message.messageSnapshots ?? message.message_snapshots;
    if (typeof message.content !== "string" && !Array.isArray(snapshots)) return;
    pendingEmptyEdits.delete(message.id);
    if (typeof message.content === "string" && message.content) {
        invalidateTranslation(message.id, message.content);
    } else if (Array.isArray(snapshots)) {
        invalidateTranslation(message.id, snapshots[0]?.message?.content || "");
    } else {
        // Empty raw text can be a forwarded message. The store may process
        // this dispatch after us; read only its snapshot after dispatch.
        // Never let an older queued partial event override a later edit.
        const { id } = message;
        const token = {};
        pendingEmptyEdits.set(id, token);
        queueMicrotask(() => {
            if (pendingEmptyEdits.get(id) !== token) return;
            pendingEmptyEdits.delete(id);
            const stored = currentMessage(message.channel_id, id);
            invalidateTranslation(id, stored?.messageSnapshots?.[0]?.message?.content || "");
        });
    }
}

function currentMessage(channel: string | undefined, id: string): Message | undefined {
    if (!channel) return;
    try { return MessageStore.getMessage(channel, id); }
    catch { /* Discord changed store or this message is not loaded. */ }
}

function requestCurrent(channel: string, id: string, request: UnderMessageRequest) {
    if (latestTranslation.get(id) !== request) return false;
    const now = currentMessage(channel, id);
    if (now && getMessageContent(now) !== request.content) {
        invalidateTranslation(id, getMessageContent(now));
        return false;
    }
    return true;
}

function hasCurrentDisplay(channel: string, id: string) {
    const shown = shownTranslations.get(id);
    if (!shown || shown.stale) return false;
    const now = currentMessage(channel, id);
    if (now && getMessageContent(now) !== shown.content) {
        invalidateTranslation(id, getMessageContent(now));
        return false;
    }
    return true;
}

function finishTranslation(id: string, request: UnderMessageRequest) {
    const pending = `${id}:${request.content}`;
    for (const requests of [translatingMessages, explainingMessages])
        if (requests.get(pending) === request) requests.delete(pending);
    if (latestTranslation.get(id) === request) latestTranslation.delete(id);
}

async function translateMessage(message: Message) {
    const content = getMessageContent(message);
    if (!content) return;

    const pending = `${message.id}:${content}`;
    const request: UnderMessageRequest = { content };
    latestTranslation.set(message.id, request);
    const isLatest = () => requestCurrent(message.channel_id, message.id, request);

    try {
        // Someone's name on its own: the translation of a name is the name.
        if (isJustAName(content, message.channel_id)) {
            if (isLatest()) showUnderMessage(message.id, { text: content }, content);
            return;
        }

        const author = (message.author as any)?.globalName || message.author?.username;
        const mine = message.author?.id === UserStore.getCurrentUser()?.id;
        const context = collectContext(message.channel_id, message.id, author, { kind: "received", text: content, mine });
        request.translationIdentity = translationIdentity(content, context, mine);
        const existing = translatingMessages.get(pending);
        if (existing && existing.translationIdentity === request.translationIdentity) {
            if (existing.batch) existing.explicitSingle = message;
            latestTranslation.set(message.id, existing);
            return;
        }

        translatingMessages.set(pending, request);
        const result = await translate("received", content, context, mine, undefined, isLatest);
        if (isLatest()) showUnderMessage(message.id, result, content);
    } catch (e) {
        if (isLatest()) notify(e, "failure");
    } finally {
        finishTranslation(message.id, request);
    }
}

async function explainMessage(message: Message) {
    const content = getMessageContent(message);
    if (!content) return;

    const pending = `${message.id}:${content}`;
    const request: UnderMessageRequest = { content };
    latestTranslation.set(message.id, request);
    const isLatest = () => requestCurrent(message.channel_id, message.id, request);
    try {
        const author = (message.author as any)?.globalName || message.author?.username;
        const mine = message.author?.id === UserStore.getCurrentUser()?.id;
        const context = collectContext(message.channel_id, message.id, author, { kind: "explain", text: content, mine });
        request.explanationIdentity = explanationIdentity(content, context);
        const existing = explainingMessages.get(pending);
        if (existing && existing.explanationIdentity === request.explanationIdentity) {
            latestTranslation.set(message.id, existing);
            return;
        }

        explainingMessages.set(pending, request);
        const result = await translate("explain", content, context, false, undefined, isLatest);
        if (isLatest()) showUnderMessage(message.id, { ...result, explained: true }, content);
    } catch (e) {
        if (isLatest()) notify(e, "failure");
    } finally {
        finishTranslation(message.id, request);
    }
}

/** Chats with a "translate all below" still being answered: a second click would ask for it all twice. */
const translatingBelow = new Map<string, object>();

/**
 * Every message from this one down that is someone else's and not yet shown
 * translated, in as few requests as it takes, each translation under its own
 * message as soon as its request is answered. A failure stops the rest and is
 * said once, as a single translation's is; what had arrived stays.
 */
async function translateBelow(message: Message) {
    const channel = message.channel_id;
    if (translatingBelow.has(channel)) return;

    // Keep an individual request for the same text. If the message was
    // edited, the batch may take over on just that message's new snapshot.
    const items = belowToTranslate(channel, message.id, id => hasCurrentDisplay(channel, id))
        .map(item => ({ ...item, identity: translationIdentity(item.text, collectContext(channel, item.id, item.author, { kind: "received", text: item.text })) }))
        .filter(({ id, text, identity }) => {
            const latest = latestTranslation.get(id);
            if (latest?.content === text && (latest.explanationIdentity !== undefined || latest.translationIdentity === identity)) return false;
            const pending = translatingMessages.get(`${id}:${text}`);
            if (!pending || pending.translationIdentity !== identity) return true;
            latestTranslation.set(id, pending);
            return false;
        });
    if (!items.length) return;

    const requests = new Map<string, UnderMessageRequest>();
    for (const { id, text, identity } of items) {
        const request = { content: text, batch: true, translationIdentity: identity };
        requests.set(id, request);
        translatingMessages.set(`${id}:${text}`, request);
        latestTranslation.set(id, request);
    }
    const isCurrent = (id: string, request: UnderMessageRequest) => requestCurrent(channel, id, request);

    const batch = {};
    translatingBelow.set(channel, batch);
    try {
        await translateBatch(channel, items.map(({ identity, ...item }) => item), (id, result) => {
            const request = requests.get(id);
            if (!request) return;
            if (isCurrent(id, request)) showUnderMessage(id, result, request.content);
            finishTranslation(id, request);
        }, undefined, () => [...requests].some(([id, request]) => isCurrent(id, request)));
        // A successful batch can omit a message already in the reading language.
        // Ordinary batch items stay omitted. An explicit single click that joined
        // that item must behave as a single translation, once, if still current.
        const fallback: Message[] = [];
        for (const [id, request] of requests) {
            if (!request.explicitSingle || !isCurrent(id, request)) continue;
            const clicked = currentMessage(channel, id) ?? request.explicitSingle;
            finishTranslation(id, request);
            fallback.push(clicked);
        }
        await Promise.all(fallback.map(translateMessage));
    } catch (e) {
        if (!wasCancelled(e) && items.some(({ id }) => {
            const request = requests.get(id);
            return request && isCurrent(id, request);
        })) notify(e, "failure");
    } finally {
        for (const [id, request] of requests) finishTranslation(id, request);
        if (translatingBelow.get(channel) === batch) translatingBelow.delete(channel);
    }
}

const messageCtxPatch: NavContextMenuPatchCallback = (children, { message }: { message: Message; }) => {
    if (!getMessageContent(message)) return;

    const group = findGroupChildrenByChildId("copy-text", children);
    if (!group) return;

    const items = [
        <Menu.MenuItem
            id="vc-ai-trans"
            label={t("message.translate")}
            icon={TranslateIcon}
            leadingAccessory={{ type: "icon", icon: TranslateIcon }}
            action={() => translateMessage(message)}
        />
    ];

    // Offered only where it saves something: two messages or more below this
    // one that would be translated. Right after AI Translate, before the rest.
    if (belowToTranslate(message.channel_id, message.id, id => {
        const shown = shownTranslations.get(id);
        const now = currentMessage(message.channel_id, id);
        return !!shown && !shown.stale && (!now || shown.content === getMessageContent(now));
    }).length)
        items.push(
            <Menu.MenuItem
                id="vc-ai-trans-below"
                label={t("message.translateBelow")}
                action={() => translateBelow(message)}
            />
        );

    if (settings.store.explain)
        items.push(
            <Menu.MenuItem
                id="vc-ai-explain"
                label={t("message.explain")}
                icon={ExplainIcon}
                leadingAccessory={{ type: "icon", icon: ExplainIcon }}
                action={() => explainMessage(message)}
            />
        );

    // Your own message only: a correction of somebody else's writing is not
    // something to hand them, and this is the way to ask again for one that
    // went by, or to ask at all when the message was too short to catch.
    if (settings.store.aiLearn && message.author?.id === UserStore.getCurrentUser()?.id)
        items.push(
            <Menu.MenuItem
                id="vc-ai-learn"
                label={t("message.correct")}
                icon={CorrectIcon}
                leadingAccessory={{ type: "icon", icon: CorrectIcon }}
                action={() => askForCorrection(message.channel_id, getMessageContent(message), true, message)}
            />
        );

    group.splice(group.findIndex(c => c?.props?.id === "copy-text") + 1, 0, ...items);
};

/** Channel and text of every message being translated on its way out. */
const inFlight = new Set<string>();
let translationActivation = 0;

/**
 * AI Learn: one request for how a native speaker would have written the
 * message. Nothing waits on it, and a failure says nothing when nobody asked:
 * a suggestion that arrives by itself must not interrupt a conversation with
 * an error. The log keeps it either way.
 *
 * Asked for by hand, it always answers, "nothing to change" included. That is
 * the whole difference between the two: silence is an answer only when the
 * question was never put.
 */
async function askForCorrection(channelId: string, sent: string, asked = false, message?: Message) {
    const target = message && { id: message.id, channel: channelId, content: sent };
    if (target) {
        requestedCorrections.delete(target.id);
        if (requestedCorrections.size >= 100) requestedCorrections.delete(requestedCorrections.keys().next().value!);
        requestedCorrections.set(target.id, target);
    }
    const isCurrent = () => !target || manualCurrent(target);
    const remember = (fixed: Fixed) => { if (target) rememberManualCorrection(target, fixed); };
    try {
        const { text } = await translate("correct", sent, collectContext(channelId, target?.id, undefined, { kind: "correct", text: sent, strictAnchor: !!target }), false, undefined, asked ? isCurrent : false);
        if (!text || !isCurrent()) return;

        const { native, why } = splitCorrection(text);

        if (sameMessage(sent, native)) {
            if (asked) remember({ parts: [], why: "" });
            return;
        }

        if (target) remember({ parts: changedWords(sent, native), why });
        keepCorrection({ typed: sent, native, why, at: Date.now() });
    } catch (e) {
        if (asked && isCurrent()) notify(e, "failure");
    } finally {
        if (target && requestedCorrections.get(target.id) === target) requestedCorrections.delete(target.id);
    }
}

/**
 * A new message on its way out: translate it in place, or hold it back.
 *
 * Everything happens inside the try, the checks included. Vencord catches
 * whatever a listener throws and then sends the message anyway, so a throw
 * anywhere in here, outside the try, would send it untranslated whatever the
 * "if the translation fails" setting says.
 */
async function translateOutgoing(channelId: string, message: MessageObject, options?: unknown) {
    const original = message.content;
    const sending = channelId + "\n" + original;

    try {
        if (!original) return;
        if (!isChannelEnabled(channelId)) return;
        // "\:)\" has nothing to translate, but its backslashes still have to go.
        if (isNotWorthTranslating(original) && !keepPieces(original, true).pieces.length) return;
        // Someone in the chat being called by name, and nothing else: there is
        // nothing to translate, and a nickname on its own is exactly what a
        // model mistakes for a word.
        if (isJustAName(original, channelId)) return;

        // AI Learn: this is the writer having a go at the language themselves,
        // not a message to translate. It goes as typed and the chat box waits
        // on nothing; the automatic correction is kept in AI Learn history.
        // Script decides it here, for free, and where two languages share an
        // alphabet it cannot, which is said plainly in core/learn.ts.
        if (settings.store.aiLearn && looksLikeOwnAttempt(original, scriptShare(original, settings.store.sentLanguage))) {
            // The writer's own \markers\ still have to come off, exactly as
            // they would if this were being translated.
            const kept = keepPieces(original, true);
            message.content = (kept.pieces.length ? kept.restore(kept.masked) : original) ?? original;

            void askForCorrection(channelId, message.content);
            return;
        }

        // A message can wait on a provider's budget with its text still in the
        // chat box; Enter pressed again meanwhile must not send it a second time.
        if (inFlight.has(sending)) return { cancel: true };
        inFlight.add(sending);

        // Escape gives up on a translation that is keeping the chat box
        // waiting. The key is watched rather than taken, so Discord keeps
        // doing whatever else it does with it.
        const giveUp = new AbortController();
        const activation = translationActivation;
        const cancelled = new Promise<never>((_, reject) => {
            giveUp.signal.onabort = () => reject(new Error(CANCELLED));
        });
        const onKey = (e: KeyboardEvent) => void (e.key === "Escape" && giveUp.abort());
        document.addEventListener("keydown", onKey, true);

        try {
            // The desktop bridge cannot stop an HTTP call already handed over,
            // but giving up must release the composer and hold the message now.
            const asking = translate("sent", original, collectContext(channelId, undefined, undefined, { kind: "sent", text: original }), false, giveUp.signal, () => activation === translationActivation);
            message.content = (await Promise.race([asking, cancelled])).text;
            // Show Original may never hold back or change a send.
            try {
                const userId = UserStore.getCurrentUser()?.id;
                if (settings.store.showOriginal && userId && message.content !== original)
                    expectSend(message, options, { channelId, userId, original, sent: message.content });
            } catch { }
        } finally {
            giveUp.signal.onabort = null;
            document.removeEventListener("keydown", onKey, true);
            inFlight.delete(sending);
        }
    } catch (e) {
        // Given up on: the message stays in the chat box exactly as typed, and
        // a word says so, because an untouched box says nothing by itself.
        if (wasCancelled(e)) {
            notify(t("message.cancelled"), "message");
            return { cancel: true };
        }

        notify(e, "failure");

        // Sending the untranslated text would quietly defeat the point of the
        // plugin, so by default the message is held back. Discord keeps what
        // was typed in the chat box, so nothing is lost. Sent as typed means
        // exactly that, even if the failure came after the text was replaced.
        if (settings.store.onError === "sendAsTyped") {
            message.content = original;
            return;
        }
        return { cancel: true };
    }
}

// --- plugin ---

export default definePlugin({
    name: "AI Translate",
    description: "Translate your outgoing (and incoming) Discord messages with an LLM, per chat, without wrecking your writing style.",
    // Vencord's tags are a closed list, and "Translate" is not on it: the
    // plugin list filters by them, so an invented one filters nothing.
    tags: ["Chat", "Utility"],
    authors: [{ name: "「OI」茂住", id: 1418804885066874880n }],
    settings,

    // Source code and support: Vencord draws the title bar itself, so the row
    // goes here, where it lands beside the authors.
    settingsAboutComponent: SettingsHeader,

    // Whoever installed it did so to use it; hunting for a switch first is noise.
    enabledByDefault: true,

    start() {
        migrateSettings();
        void setUpKeys();
        scheduleUpdateCheck();
        // Show Original links nothing unless this works; sent-link.ts logs why not.
        watchSends(MessageActions, () => UserStore.getCurrentUser()?.id);
    },

    stop() {
        cancelUpdateCheck();
        unwatchSends();
        // Flux handlers are absent while the plugin is disabled. Neither a
        // pending result nor an in-memory manual correction can be trusted
        // across that gap; the already saved learning history stays intact.
        // An empty-text Flux event can have deferred source validation.
        // Never allow an event from the previous activation to run after restart.
        pendingEmptyEdits.clear();
        translationActivation++;
        // Retire old requests without disturbing their successors after restart.
        latestTranslation.clear();
        translatingMessages.clear();
        explainingMessages.clear();
        translatingBelow.clear();
        requestedCorrections.clear();
        if (manualCorrections.size) {
            manualCorrections.clear();
            for (const tell of correctionListeners) tell();
        }
    },

    flux: {
        MESSAGE_UPDATE: event => { sentEdited(event?.message); sourceChanged(event); },
        MESSAGE_DELETE: ({ id, mlDeleted }) => {
            if (typeof id !== "string") return;
            forgetSent(id);
            forgetTranslation(id, mlDeleted === true);
        },
        MESSAGE_DELETE_BULK: ({ ids, mlDeleted }) => {
            if (Array.isArray(ids)) for (const id of ids)
                if (typeof id === "string") {
                    forgetSent(id);
                    forgetTranslation(id, mlDeleted === true);
                }
        }
    },

    contextMenus: { "message": messageCtxPatch },

    renderMessageAccessory: props => <TranslationAccessory message={props.message} />,

    chatBarButton: {
        icon: TranslateIcon,
        render: AiTranslateChatBarIcon
    },

    messagePopoverButton: {
        icon: TranslateIcon,
        render(message: Message) {
            if (!getMessageContent(message)) return null;
            return {
                label: t("message.translate"),
                icon: TranslateIcon,
                message,
                channel: ChannelStore.getChannel(message.channel_id),
                onClick: () => void translateMessage(message)
            };
        }
    },

    onBeforeMessageSend: (channelId: string, message: MessageObject, options: unknown) => translateOutgoing(channelId, message, options)

    // No onBeforeMessageEdit, on purpose: an edit goes out exactly as typed, \markers\
    // and all, even where auto-translation is on, since editing is how a translation is put right.
});
