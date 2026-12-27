/*
 * AI Translate — which sent message an original belongs to, for Show Original.
 *
 * The pre-send listener gets Discord's message object with no id. The only link
 * to the message Discord then creates is that same object reaching
 * MessageActions.sendMessage, and the promise that call returns, which settles
 * with the server's answer. An original is kept only when every link holds;
 * otherwise nothing is shown. Text, order, time and author are never used to
 * pair a message with an original.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { record } from "./core/log";

interface Expected {
    channelId: string;
    userId: string;
    /** The options object the listener saw, when it saw one. */
    options: object | undefined;
    original: string;
    sent: string;
    at: number;
    generation: number;
    editRevision: number;
}

interface Linked {
    original: string;
    sent: string;
}

/** Why an expected send did or did not end up linked; logged without any text. */
export type Outcome = "linked" | "not seen" | "channel" | "options" | "changed" | "late" | "no promise" | "failed" | "answer";

// Between the listener and sendMessage there is only the rest of the listeners.
let hopMs = 60_000;
const MOST = 100;
const SNOWFLAKE = /^\d{16,21}$/;

const expected = new WeakMap<object, Expected>();
// The same parsed object must never be assigned to two translation operations.
const seen = new WeakSet<object>();
// An update/delete that wins the race against an ACK must also prevent linking.
const invalidated = new Map<string, number>();
let editRevision = 0;
const MAX_EVENTS = 500;
// Discord message IDs are globally unique. A contradictory receipt is never
// allowed to revive a link during this plugin session.
const conflicts = new Set<string>();
const linked = new Map<string, Linked>();
const listeners = new Map<string, Set<() => void>>();

let generation = 0;
let active = false;
let currentUser: (() => string | undefined) | undefined;
let installed: { holder: any; original: (...args: any[]) => unknown; wrapper: (...args: any[]) => unknown; own: boolean; } | undefined;
let tell: (outcome: Outcome) => void = outcome => record("info", "sent", `show original: ${outcome}`);
function report(outcome: Outcome) {
    try { tell(outcome); } catch { /* Diagnostics cannot interfere with Discord. */ }
}

const keyOf = (userId: string, channelId: string, messageId: string) => `${userId}:${channelId}:${messageId}`;

/** For tests: where outcomes go instead of the log, and how long an object may take to reach sendMessage. */
export function reportTo(report: (outcome: Outcome) => void, hop = 60_000) {
    tell = report;
    hopMs = hop;
}

/**
 * The listener changed this object's text and lets it go. Remember the object
 * itself: a copy, a later object with the same text, or this one passed again
 * links nothing.
 */
export function expectSend(message: object, options: unknown, entry: { channelId: string; userId: string; original: string; sent: string; }) {
    if (!active || !entry.userId || !message || typeof message !== "object") return;
    if (seen.has(message)) {
        expected.delete(message);
        return;
    }
    seen.add(message);
    const mine: Expected = { ...entry, options: options && typeof options === "object" ? options : undefined, at: Date.now(), generation, editRevision };
    expected.set(message, mine);
    const timer: any = setTimeout(() => {
        if (expected.get(message) !== mine) return;
        expected.delete(message);
        report("not seen");
    }, hopMs);
    timer?.unref?.();
}

/** Wraps sendMessage once, passing every call through unchanged and returning its own result. */
export function watchSends(holder: any, getCurrentUser?: () => string | undefined): boolean {
    currentUser = getCurrentUser;
    active = true;
    generation++;
    if (installed) {
        if (installed.holder !== holder) return unwatchable();
        try {
            // Another wrapper may still call ours. Reattach only if the exact
            // native function was restored; never overwrite somebody else's.
            if (holder.sendMessage !== installed.original) return true;
            installed = undefined;
        } catch { return unwatchable(); }
    }

    let original: unknown;
    let own = false;
    try {
        original = holder?.sendMessage;
        own = Object.prototype.hasOwnProperty.call(holder, "sendMessage");
    } catch {
        return unwatchable();
    }
    if (typeof original !== "function") return unwatchable();

    const send = original as (...args: any[]) => unknown;
    const wrapper = function (this: unknown, ...args: any[]) {
        const message = args[1];
        const found = active && message && typeof message === "object" ? expected.get(message) : undefined;
        if (found) expected.delete(message);
        // Kept before the plugin last stopped: not linked, and nothing to say.
        const entry = found?.generation === generation ? found : undefined;
        // Judged on what sendMessage is handed, before it can touch anything.
        let refused: Outcome | undefined;
        try { refused = entry && refusal(entry, args); } catch { refused = "changed"; }
        const result = send.apply(this, args);
        try {
            if (entry) refused ? report(refused) : follow(entry, result);
        } catch { /* Never let local correlation change the native result. */ }
        return result;
    };

    try {
        holder.sendMessage = wrapper;
        if (holder.sendMessage !== wrapper) return unwatchable();
    } catch {
        return unwatchable();
    }
    installed = { holder, original: send, wrapper, own };
    return true;
}

/** Whether sends can be linked at all: when not, the setting stays paused. */
export function sendsWatched() {
    try {
        return active && !!installed && installed.holder.sendMessage !== installed.original;
    } catch { return false; }
}

function unwatchable() {
    // Nothing can be linked; the setting then shows nothing at all.
    active = false;
    try { record("info", "sent", "show original: sendMessage could not be watched"); } catch { /* Diagnostics only. */ }
    return false;
}

/** Stops linking. The wrapper is taken off unless something wrapped it since; then it only passes calls through. */
export function unwatchSends() {
    active = false;
    currentUser = undefined;
    generation++;
    invalidated.clear();
    conflicts.clear();
    try {
        if (installed && installed.holder.sendMessage === installed.wrapper) {
            if (installed.own) installed.holder.sendMessage = installed.original;
            else delete installed.holder.sendMessage;
            installed = undefined;
        }
    } catch { }
    const ids = [...linked.keys()];
    linked.clear();
    for (const key of ids) notifyLinkChange(key.slice(key.lastIndexOf(":") + 1));
}

function refusal(entry: Expected, [channelId, message, , options]: any[]): Outcome | undefined {
    if (currentUser && currentUser() !== entry.userId) return "answer";
    if (Date.now() - entry.at > hopMs) return "late";
    if (channelId !== entry.channelId) return "channel";
    if (entry.options && options !== entry.options) return "options";
    if (message.content !== entry.sent) return "changed";
}

function follow(entry: Expected, result: unknown) {
    if (entry.generation !== generation) return;
    if (!result || typeof (result as any).then !== "function") return report("no promise");

    (result as Promise<any>).then(answer => {
        try {
            if (!active || entry.generation !== generation || (currentUser && currentUser() !== entry.userId)) return;
            const body = answer?.body;
            const ok = answer?.ok !== false && (answer?.status === undefined || answer.status >= 200 && answer.status < 300);
            if (!ok || !body || typeof body.id !== "string" || !SNOWFLAKE.test(body.id) || body.channel_id !== entry.channelId
                || body.author?.id !== entry.userId || body.content !== entry.sent || body.edited_timestamp != null
                || (invalidated.get(body.id) ?? 0) > entry.editRevision) return report("answer");
            const key = keyOf(entry.userId, entry.channelId, body.id);
            if (conflicts.has(body.id)) return report("answer");
            if ([...linked.keys()].some(k => k.endsWith(":" + body.id))) {
                // Conflicting receipts (even across channels) cannot replace
                // an original. Do not allow a later receipt to revive the ID.
                if (conflicts.size >= MAX_EVENTS) {
                    // Extraordinary contradiction flood: pause linking rather
                    // than discard the evidence. Native sends remain untouched.
                    active = false;
                    generation++;
                    const previous = [...linked.keys()];
                    linked.clear();
                    for (const k of previous) notifyLinkChange(k.slice(k.lastIndexOf(":") + 1));
                } else {
                    conflicts.add(body.id);
                    forgetSent(body.id);
                }
                return report("answer");
            }
            link(key, { original: entry.original, sent: entry.sent });
            report("linked");
        } catch { /* Correlation errors are never send failures. */ }
    }, () => report("failed"));
}

function link(key: string, kept: Linked) {
    linked.delete(key);
    linked.set(key, kept);
    while (linked.size > MOST) {
        const evicted = linked.keys().next().value!;
        linked.delete(evicted);
        notifyLinkChange(evicted.slice(evicted.lastIndexOf(":") + 1));
    }
    notifyLinkChange(key.slice(key.lastIndexOf(":") + 1));
}

/** What was typed for this message, if it was linked to it and still reads as sent. */
export function originalOf(message: { id?: string; channel_id?: string; content?: string; author?: { id?: string; }; }, userId: string | undefined) {
    if (!active || !userId || !message.id || !message.channel_id || message.author?.id !== userId) return;
    const kept = linked.get(keyOf(userId, message.channel_id, message.id));
    return kept && kept.sent === message.content ? kept.original : undefined;
}

/** A delete/content edit may arrive before the corresponding transport ACK. */
function noteInvalidation(messageId: string) {
    if (invalidated.size >= MAX_EVENTS && !invalidated.has(messageId)) {
        // A bounded log must not drop evidence for an in-flight operation.
        generation++;
        invalidated.clear();
    }
    invalidated.set(messageId, ++editRevision);
}

/** A message removed: its original goes with it. */
export function forgetSent(messageId: string) {
    noteInvalidation(messageId);
    for (const key of [...linked.keys()])
        if (key.endsWith(":" + messageId)) linked.delete(key);
    notifyLinkChange(messageId);
}

/** A message whose text changed no longer matches what was typed for it. An update without text changes nothing. */
export function sentEdited(message: { id?: string; content?: unknown; } | undefined) {
    if (!message?.id || typeof message.content !== "string") return;
    noteInvalidation(message.id);
    for (const [key, kept] of [...linked])
        if (key.endsWith(":" + message.id) && kept.sent !== message.content) {
            linked.delete(key);
            notifyLinkChange(message.id);
        }
}

function notifyLinkChange(messageId: string) {
    for (const redraw of [...(listeners.get(messageId) ?? [])]) {
        try { redraw(); } catch { /* A stale accessory cannot break sending or stop. */ }
    }
}

/** An accessory asks to be drawn again when its message is linked or forgotten. */
export function onLinkChange(messageId: string, redraw: () => void) {
    const set = listeners.get(messageId) ?? new Set<() => void>();
    listeners.set(messageId, set.add(redraw));
    return () => {
        set.delete(redraw);
        if (!set.size && listeners.get(messageId) === set) listeners.delete(messageId);
    };
}
