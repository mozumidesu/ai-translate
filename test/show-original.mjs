/*
 * Show Original: what was typed is shown only under the message that the very
 * object the pre-send listener changed became, by the id in sendMessage's own
 * answer. Nothing is paired by text, order, time or author. Runs sent-link.ts
 * itself, then the plugin's own listener, accessory and Flux handlers around it.
 *
 *   ESBUILD=node_modules/esbuild node test/show-original.mjs
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const compiler = process.env.ESBUILD;
const esbuild = createRequire(import.meta.url)(compiler ? (isAbsolute(compiler) ? compiler : resolve(root, compiler)) : "esbuild");
const work = mkdtempSync(join(tmpdir(), "ait-show-original-"));
esbuild.buildSync({ entryPoints: [join(root, "sent-link.ts")], bundle: true, format: "esm", platform: "neutral", outfile: join(work, "sent-link.mjs"), logLevel: "silent" });
let copies = 0;
// Each case gets a module of its own: the link's state lives in it.
const fresh = () => import(pathToFileURL(join(work, "sent-link.mjs")).href + "?" + ++copies);

const ID = n => String(1_400_000_000_000_000_000n + BigInt(n));
const settle = () => new Promise(r => setImmediate(r));
const wait = ms => new Promise(r => setTimeout(r, ms));

/** sent-link.ts beside a fake MessageActions whose sendMessage answers only when told to. */
async function lab({ hop = 40, holder } = {}) {
    const m = await fresh();
    const outcomes = [];
    m.reportTo(outcome => outcomes.push(outcome), hop);
    const calls = [];
    holder ??= {
        sendMessage(channelId, message, ready, options) {
            const call = { channelId, message, ready, options, self: this, args: arguments.length };
            calls.push(call);
            return call.promise = new Promise((done, fail) => Object.assign(call, { done, fail }));
        }
    };
    const native = holder.sendMessage;
    const watched = m.watchSends(holder);
    // What Discord's queue hands back for a message it created from that call.
    const answer = (call, id, body = {}, top = {}) => call.done({ ok: true, status: 200, body: { id, channel_id: call.channelId, author: { id: "me" }, content: call.message.content, nonce: "local", ...body }, ...top });
    // What translateOutgoing does: changes the object's text, then expects it.
    const prepare = (channelId, typed, translated, options = {}, userId = "me") => {
        const message = { content: translated, tts: false, invalidEmojis: [], validNonShortcutEmojis: [] };
        m.expectSend(message, options, { channelId, userId, original: typed, sent: translated });
        return { message, options };
    };
    const send = (channelId, { message, options }) => holder.sendMessage(channelId, message, undefined, options);
    const shown = (channelId, id, content, author = "me", me = "me") => m.originalOf({ id, channel_id: channelId, content, author: { id: author } }, me);
    return { m, holder, native, watched, calls, outcomes, answer, prepare, send, shown };
}

let passed = 0, failed = 0;
async function check(name, body) {
    try {
        await body();
        passed++;
        console.log("PASS " + name);
    } catch (e) {
        failed++;
        console.log("FAIL " + name + ": " + (e?.message ?? e));
    }
}

// --- the link itself ---

await check("the message the very object became shows what was typed", async () => {
    const x = await lab();
    const sent = x.prepare("A", "привет", "hello");
    x.send("A", sent);
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), "привет");
    assert.deepEqual(x.outcomes, ["linked"]);
});

await check("sendMessage is passed through untouched and its own promise returned", async () => {
    const x = await lab();
    const sent = x.prepare("A", "привет", "hello", { flags: 0 });
    const result = x.holder.sendMessage("A", sent.message, true, sent.options);
    const call = x.calls[0];
    assert.equal(result, call.promise);
    assert.equal(call.self, x.holder);
    assert.equal(call.message, sent.message);
    assert.equal(call.options, sent.options);
    assert.equal(call.ready, true);
    assert.equal(call.args, 4);
    assert.equal(sent.message.content, "hello");
    assert.deepEqual(Object.keys(sent.message), ["content", "tts", "invalidEmojis", "validNonShortcutEmojis"]);
    const other = x.holder.sendMessage("B", { content: "untracked" });
    assert.equal(other, x.calls[1].promise);
    assert.equal(x.calls[1].args, 2);
});

await check("another message with the same text, in this chat or another, shows nothing", async () => {
    const x = await lab();
    x.send("A", x.prepare("A", "привет", "hello"));
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(2), "hello"), undefined);
    assert.equal(x.shown("B", ID(1), "hello"), undefined);
    assert.equal(x.shown("A", ID(1), "hello", "other"), undefined);
});

await check("identical translations answered in reverse order keep their own originals", async () => {
    const x = await lab();
    x.send("A", x.prepare("A", "привет", "hello"));
    x.send("A", x.prepare("A", "здравствуй", "hello"));
    x.answer(x.calls[1], ID(2));
    await settle();
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), "привет");
    assert.equal(x.shown("A", ID(2), "hello"), "здравствуй");
});

await check("identical translations in two chats keep their own originals", async () => {
    const x = await lab();
    x.send("A", x.prepare("A", "привет", "hello"));
    x.send("B", x.prepare("B", "салам", "hello"));
    x.answer(x.calls[1], ID(2));
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), "привет");
    assert.equal(x.shown("B", ID(2), "hello"), "салам");
    assert.equal(x.shown("A", ID(2), "hello"), undefined);
});

await check("a copy of the object links nothing, and is reported as not seen", async () => {
    const x = await lab();
    const sent = x.prepare("A", "привет", "hello");
    x.send("A", { message: { ...sent.message }, options: sent.options });
    x.answer(x.calls[0], ID(1));
    await wait(80);
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    assert.deepEqual(x.outcomes, ["not seen"]);
});

await check("a new options object links nothing", async () => {
    const x = await lab();
    const sent = x.prepare("A", "привет", "hello", { flags: 0 });
    x.send("A", { message: sent.message, options: { ...sent.options } });
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    assert.deepEqual(x.outcomes, ["options"]);
});

await check("the object sent to another channel links nothing", async () => {
    const x = await lab();
    x.send("B", x.prepare("A", "привет", "hello"));
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    assert.equal(x.shown("B", ID(1), "hello"), undefined);
    assert.deepEqual(x.outcomes, ["channel"]);
});

await check("text changed after the listener (another plugin) links nothing", async () => {
    const x = await lab();
    const sent = x.prepare("A", "привет", "hello");
    sent.message.content = "hello!";
    x.send("A", sent);
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello!"), undefined);
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    assert.deepEqual(x.outcomes, ["changed"]);
});

await check("cancelled after the listener: nothing, and the next send of the same text links nothing", async () => {
    const x = await lab();
    x.prepare("A", "привет", "hello");
    await wait(80);
    assert.deepEqual(x.outcomes, ["not seen"]);
    x.send("A", { message: { content: "hello" }, options: {} });
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    assert.deepEqual(x.outcomes, ["not seen"]);
});

await check("a send that reaches sendMessage after the wait links nothing", async () => {
    const x = await lab();
    const sent = x.prepare("A", "привет", "hello");
    await wait(80);
    x.send("A", sent);
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    assert.deepEqual(x.outcomes, ["not seen"]);
});

await check("the same object sent twice links only the first call", async () => {
    const x = await lab();
    const sent = x.prepare("A", "привет", "hello");
    x.send("A", sent);
    x.send("A", sent);
    x.answer(x.calls[1], ID(2));
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), "привет");
    assert.equal(x.shown("A", ID(2), "hello"), undefined);
});

await check("a failed send links nothing, nor does its resend, with the same object or a new one", async () => {
    const x = await lab();
    const sent = x.prepare("A", "привет", "hello");
    x.send("A", sent);
    x.calls[0].fail(new Error("offline"));
    await settle();
    assert.deepEqual(x.outcomes, ["failed"]);
    x.send("A", sent);
    x.send("A", { message: { content: "hello" }, options: sent.options });
    x.answer(x.calls[1], ID(1));
    x.answer(x.calls[2], ID(2));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    assert.equal(x.shown("A", ID(2), "hello"), undefined);
    assert.deepEqual(x.outcomes, ["failed"]);
});

await check("answers that do not prove the message link nothing", async () => {
    const bad = [
        [{}, { ok: false }],
        [{}, { status: 429 }],
        [{ id: undefined }],
        [{ id: "local-nonce" }],
        [{ id: 1400000000000000001 }],
        [{ channel_id: "B" }],
        [{ author: { id: "other" } }],
        [{ author: undefined }],
        [{ content: "hello " }],
        [{ content: "Hello" }]
    ];
    for (const [body, top] of bad) {
        const x = await lab();
        x.send("A", x.prepare("A", "привет", "hello"));
        x.answer(x.calls[0], ID(1), body, top);
        await settle();
        assert.equal(x.shown("A", ID(1), "hello"), undefined, JSON.stringify(body ?? top));
        assert.deepEqual(x.outcomes, ["answer"], JSON.stringify([body, top]));
    }
    const x = await lab();
    x.send("A", x.prepare("A", "привет", "hello"));
    x.calls[0].done(undefined);
    await settle();
    assert.deepEqual(x.outcomes, ["answer"]);
});

await check("a sendMessage that returns no promise links nothing", async () => {
    const holder = { sendMessage: () => ({ body: { id: ID(1) } }) };
    const x = await lab({ holder });
    x.send("A", x.prepare("A", "привет", "hello"));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    assert.deepEqual(x.outcomes, ["no promise"]);
});

await check("a throwing sendMessage throws as before and its object is spent", async () => {
    let fail = true;
    const calls = [];
    const holder = {
        sendMessage(channelId, message) {
            calls.push(message);
            if (fail) throw new Error("native");
            return Promise.resolve({ ok: true, body: { id: ID(1), channel_id: channelId, author: { id: "me" }, content: message.content } });
        }
    };
    const x = await lab({ holder });
    const sent = x.prepare("A", "привет", "hello");
    assert.throws(() => x.send("A", sent), /native/);
    fail = false;
    await x.send("A", sent);
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    assert.equal(calls.length, 2);
});

await check("attachments sent another way than sendMessage link nothing", async () => {
    const x = await lab();
    const sent = x.prepare("A", "привет", "hello", { attachmentsToUpload: [{ id: "file" }] });
    const upload = (channelId, message) => Promise.resolve({ ok: true, body: { id: ID(1), channel_id: channelId, author: { id: "me" }, content: message.content } });
    await upload("A", sent.message);
    await wait(80);
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    assert.deepEqual(x.outcomes, ["not seen"]);
});

await check("a reply, its reference in the same options object, links as any send", async () => {
    const x = await lab();
    const sent = x.prepare("A", "привет", "hello", { messageReference: { channel_id: "A", message_id: ID(9) }, allowedMentions: { replied_user: true } });
    x.send("A", sent);
    x.answer(x.calls[0], ID(1), { message_reference: { message_id: ID(9) } });
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), "привет");
    assert.equal(x.shown("A", ID(9), "hello"), undefined);
});

await check("an expected send for one account shows nothing to another", async () => {
    const x = await lab();
    x.send("A", x.prepare("A", "привет", "hello"));
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello", "me", "other"), undefined);
    assert.equal(x.shown("A", ID(1), "hello", "other", "other"), undefined);
    assert.equal(x.shown("A", ID(1), "hello", "me", null), undefined);
    const y = await lab();
    y.send("A", y.prepare("A", "привет", "hello", {}, "first"));
    y.answer(y.calls[0], ID(1), { author: { id: "second" } });
    await settle();
    assert.deepEqual(y.outcomes, ["answer"]);
    assert.equal(y.shown("A", ID(1), "hello", "second", "second"), undefined);
});

// --- after the send ---

await check("an edit takes the original away, and editing back does not return it", async () => {
    const x = await lab();
    x.send("A", x.prepare("A", "привет", "hello"));
    x.answer(x.calls[0], ID(1));
    await settle();
    x.m.sentEdited({ id: ID(1), content: "hello" });
    assert.equal(x.shown("A", ID(1), "hello"), "привет");
    x.m.sentEdited({ id: ID(1), embeds: [{}] });
    assert.equal(x.shown("A", ID(1), "hello"), "привет");
    x.m.sentEdited({ id: ID(1), content: "hello there" });
    assert.equal(x.shown("A", ID(1), "hello there"), undefined);
    x.m.sentEdited({ id: ID(1), content: "hello" });
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
});

await check("a message whose text differs from what was sent shows nothing, even unannounced", async () => {
    const x = await lab();
    x.send("A", x.prepare("A", "привет", "hello"));
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello, edited"), undefined);
    assert.equal(x.shown("A", ID(1), "hello"), "привет");
});

await check("a delete or a bulk delete takes only that message's original", async () => {
    const x = await lab();
    for (const n of [1, 2, 3]) x.send("A", x.prepare("A", "typed " + n, "sent " + n));
    x.calls.forEach((call, i) => x.answer(call, ID(i + 1)));
    await settle();
    x.m.forgetSent(ID(1));
    assert.equal(x.shown("A", ID(1), "sent 1"), undefined);
    assert.equal(x.shown("A", ID(2), "sent 2"), "typed 2");
    for (const id of [ID(2)]) x.m.forgetSent(id);
    assert.equal(x.shown("A", ID(2), "sent 2"), undefined);
    assert.equal(x.shown("A", ID(3), "sent 3"), "typed 3");
});

await check("a drawn accessory is told when its message is linked, edited, removed or the plugin stops", async () => {
    const x = await lab();
    const told = [];
    const off = x.m.onLinkChange(ID(1), () => told.push("1"));
    x.m.onLinkChange(ID(2), () => told.push("2"));
    x.send("A", x.prepare("A", "привет", "hello"));
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.deepEqual(told, ["1"]);
    x.m.sentEdited({ id: ID(1), content: "changed" });
    assert.deepEqual(told, ["1", "1"]);
    off();
    x.send("A", x.prepare("A", "a", "b"));
    x.answer(x.calls[1], ID(2));
    await settle();
    x.m.unwatchSends();
    assert.deepEqual(told, ["1", "1", "2", "2"]);
});

await check("only the newest hundred originals are kept", async () => {
    const x = await lab();
    for (let n = 1; n <= 101; n++) {
        x.send("A", x.prepare("A", "typed " + n, "sent " + n));
        x.answer(x.calls.at(-1), ID(n));
    }
    await settle();
    assert.equal(x.shown("A", ID(1), "sent 1"), undefined);
    assert.equal(x.shown("A", ID(2), "sent 2"), "typed 2");
    assert.equal(x.shown("A", ID(101), "sent 101"), "typed 101");
});

// --- the wrapper's life ---

await check("stopping puts sendMessage back and forgets every original", async () => {
    const x = await lab();
    x.send("A", x.prepare("A", "привет", "hello"));
    x.answer(x.calls[0], ID(1));
    await settle();
    x.m.unwatchSends();
    assert.equal(x.holder.sendMessage, x.native);
    assert.equal(x.m.sendsWatched(), false);
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    x.prepare("A", "a", "b");
    await wait(80);
    assert.deepEqual(x.outcomes, ["linked"]);
});

await check("an answer that arrives after a stop links nothing, also once started again", async () => {
    const x = await lab();
    x.send("A", x.prepare("A", "привет", "hello"));
    x.m.unwatchSends();
    x.m.watchSends(x.holder);
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    assert.deepEqual(x.outcomes, []);
});

await check("an object expected before a stop links nothing after a start", async () => {
    const x = await lab();
    const sent = x.prepare("A", "привет", "hello");
    x.m.unwatchSends();
    x.m.watchSends(x.holder);
    x.send("A", sent);
    x.answer(x.calls[0], ID(1));
    await wait(80);
    assert.equal(x.shown("A", ID(1), "hello"), undefined);
    assert.deepEqual(x.outcomes, []);
});

await check("starting again wraps once, not twice", async () => {
    const x = await lab();
    x.m.unwatchSends();
    assert.equal(x.m.watchSends(x.holder), true);
    assert.equal(x.m.watchSends(x.holder), true);
    x.send("A", x.prepare("A", "привет", "hello"));
    assert.equal(x.calls.length, 1);
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.deepEqual(x.outcomes, ["linked"]);
});

await check("a wrapper put on top by someone else stays, passes through, and links again after a start", async () => {
    const x = await lab();
    const ours = x.holder.sendMessage;
    const foreign = function (...args) { return ours.apply(this, args); };
    x.holder.sendMessage = foreign;
    x.m.unwatchSends();
    assert.equal(x.holder.sendMessage, foreign);
    x.prepare("A", "a", "b");
    const loose = { message: { content: "b" }, options: {} };
    x.send("A", loose);
    x.answer(x.calls[0], ID(1));
    await settle();
    assert.equal(x.shown("A", ID(1), "b"), undefined);
    assert.equal(x.m.watchSends(x.holder), true);
    assert.equal(x.holder.sendMessage, foreign);
    x.send("A", x.prepare("A", "привет", "hello"));
    assert.equal(x.calls.length, 2);
    x.answer(x.calls[1], ID(2));
    await settle();
    assert.equal(x.shown("A", ID(2), "hello"), "привет");
});

await check("a sendMessage found on the prototype is left there after a stop", async () => {
    class Actions { sendMessage() { return Promise.resolve({}); } }
    const holder = new Actions();
    const x = await lab({ holder });
    assert.equal(x.watched, true);
    assert.ok(Object.hasOwn(holder, "sendMessage"));
    x.m.unwatchSends();
    assert.equal(Object.hasOwn(holder, "sendMessage"), false);
    assert.equal(holder.sendMessage, Actions.prototype.sendMessage);
});

await check("where sendMessage cannot be wrapped, nothing is expected, shown or unlocked", async () => {
    const holders = [
        Object.freeze({ sendMessage: () => Promise.resolve({}) }),
        Object.defineProperty({}, "sendMessage", { get: () => () => Promise.resolve({}), enumerable: true }),
        { editMessage() { } },
        Object.defineProperty({}, "sendMessage", { get() { throw new Error("lazy failed"); } }),
        undefined
    ];
    for (const holder of holders) {
        const m = await fresh();
        m.reportTo(() => { }, 20);
        assert.equal(m.watchSends(holder), false);
        assert.equal(m.sendsWatched(), false);
        const message = { content: "hello" };
        m.expectSend(message, {}, { channelId: "A", userId: "me", original: "привет", sent: "hello" });
        assert.equal(m.originalOf({ id: ID(1), channel_id: "A", content: "hello", author: { id: "me" } }, "me"), undefined);
    }
});

await check("before sends are watched, nothing is expected", async () => {
    const m = await fresh();
    const outcomes = [];
    m.reportTo(outcome => outcomes.push(outcome), 20);
    m.expectSend({ content: "hello" }, {}, { channelId: "A", userId: "me", original: "привет", sent: "hello" });
    await wait(50);
    assert.deepEqual(outcomes, []);
    assert.equal(m.sendsWatched(), false);
});

// --- the plugin around it: index.tsx's listener, accessory and Flux handlers ---

const source = readFileSync(join(root, "index.tsx"), "utf8");
function slice(a, b) {
    const i = source.indexOf(a), j = source.indexOf(b, i);
    assert(i >= 0 && j > i, a);
    return source.slice(i, j);
}
const body = esbuild.transformSync(slice("interface Shown", "function languageName(") + slice("function getMessageContent(", "// --- plugin ---")
    + source.slice(source.indexOf("export default definePlugin(")).replace("export default definePlugin(", "const plugin = definePlugin("), { loader: "tsx", jsxFactory: "h", jsxFragment: "Fragment" }).code;

async function plugin(overrides = {}) {
    const link = await fresh();
    link.reportTo(() => { }, 40);
    const pending = [], notices = [], calls = [];
    const settings = { use() { return this.store; }, store: { showOriginal: true, aiLearn: false, sentLanguage: "en", onError: "hold", explain: true } };
    let me = "me", learning = false, cancelled = false;
    const MessageActions = {
        sendMessage(channelId, message, ready, options) {
            const call = { channelId, message, options };
            calls.push(call);
            return new Promise(done => call.answer = id => done({ ok: true, status: 200, body: { id, channel_id: channelId, author: { id: me }, content: message.content } }));
        }
    };
    const native = MessageActions.sendMessage;
    const h = (type, props, ...children) => ({ type, props, children });
    const text = tree => tree == null || tree === false ? "" : Array.isArray(tree) ? tree.map(text).join(" ") : typeof tree === "object" ? text(tree.children) : String(tree);
    const stubs = {
        definePlugin: x => x, SettingsHeader: () => { }, AiTranslateChatBarIcon: () => { }, ChannelStore: { getChannel: () => ({}) },
        migrateSettings: () => { }, setUpKeys: async () => { }, scheduleUpdateCheck: () => { }, cancelUpdateCheck: () => { },
        h, Fragment: Symbol("Fragment"), Menu: { MenuItem: "menuitem" }, findGroupChildrenByChildId: (_id, children) => children, belowToTranslate: () => [],
        useState: x => [x, () => { }], useEffect: () => { }, UserStore: { getCurrentUser: () => me ? { id: me } : undefined }, settings,
        Parser: { parse: x => x }, cl: x => x, t: x => x, TranslateIcon: "T", CorrectIcon: "C", ExplainIcon: "E", MessageStore: { getMessage: () => undefined },
        literalBackslashes: x => x, languageName: x => x, collectContext: () => [],
        translate: (kind, typed) => new Promise((done, fail) => pending.push({ kind, typed, finish: value => done({ text: value }), fail })),
        splitCorrection: x => ({ native: x, why: "" }), sameMessage: (a, b) => a === b, changedWords: (_a, b) => [{ text: b, changed: true }], keepCorrection: () => { },
        notify: e => notices.push(String(e)), isChannelEnabled: () => true, isNotWorthTranslating: () => false, keepPieces: () => ({ pieces: [] }), isJustAName: () => false,
        looksLikeOwnAttempt: () => learning, scriptShare: () => 1, document: { addEventListener() { }, removeEventListener() { } },
        CANCELLED: "cancel", wasCancelled: () => cancelled, MessageActions, ...link, ...overrides
    };
    const api = new Function(...Object.keys(stubs), body + "\nreturn {plugin,translateOutgoing,TranslationAccessory};")(...Object.values(stubs));
    const view = message => text(api.TranslationAccessory(api.plugin.renderMessageAccessory({ message }).props));
    // The composer: the listener with Discord's object and options, then sendMessage with both.
    async function type(channelId, typed, translated, { fail } = {}) {
        const message = { content: typed }, options = { flags: 0 };
        const listening = api.plugin.onBeforeMessageSend(channelId, message, options);
        if (pending.length && !pending.at(-1).settled) {
            const asked = pending.at(-1);
            asked.settled = true;
            fail ? asked.fail(fail) : asked.finish(translated);
        }
        const verdict = await listening;
        if (verdict?.cancel) return { verdict };
        MessageActions.sendMessage(channelId, message, undefined, options);
        return { verdict, call: calls.at(-1) };
    }
    const row = (channelId, id, content, author = "me") => ({ id, channel_id: channelId, content, author: { id: author } });
    return {
        link, settings, calls, notices, MessageActions, native, type, view, row, api,
        set me(value) { me = value; }, set learning(value) { learning = value; }, set cancelled(value) { cancelled = value; }
    };
}

await check("the plugin shows \"you wrote\" with the typed text under that sent message only", async () => {
    const x = await plugin();
    x.api.plugin.start();
    assert.equal(x.link.sendsWatched(), true);
    const { call } = await x.type("A", "привет", "hello");
    assert.equal(call.message.content, "hello");
    call.answer(ID(1));
    await settle();
    assert.match(x.view(x.row("A", ID(1), "hello")), /message\.youWrote\s+привет/);
    for (const other of [x.row("A", ID(2), "hello"), x.row("B", ID(1), "hello"), x.row("A", ID(1), "hello", "other")])
        assert.doesNotMatch(x.view(other), /message\.youWrote/);
});

await check("the plugin keeps the typed quote as it was typed", async () => {
    const x = await plugin();
    x.api.plugin.start();
    const { call } = await x.type("A", "> раз\n> два\nтри", "> one\n> two\nthree");
    call.answer(ID(1));
    await settle();
    assert.match(x.view(x.row("A", ID(1), "> one\n> two\nthree")), /message\.youWrote\s+> раз\nдва\nтри/);
});

await check("the plugin links nothing with the setting off, for AI Learn, an unchanged text, a failure sent as typed, or Escape", async () => {
    const cases = [
        ["setting off", x => { x.settings.store.showOriginal = false; }],
        ["AI Learn", x => { x.settings.store.aiLearn = true; x.learning = true; }],
        ["unchanged", () => { }, "привет"],
        ["failure sent as typed", x => { x.settings.store.onError = "sendAsTyped"; }, undefined, new Error("provider")],
        ["Escape", x => { x.cancelled = true; }, undefined, new Error("cancel")]
    ];
    for (const [name, arrange, translated = "hello", fail] of cases) {
        const x = await plugin();
        x.api.plugin.start();
        arrange(x);
        const { call } = await x.type("A", "привет", translated, { fail });
        call?.answer(ID(1));
        await settle();
        x.settings.store.showOriginal = true;
        assert.doesNotMatch(x.view(x.row("A", ID(1), call?.message.content ?? "hello")), /message\.youWrote/, name);
    }
});

await check("the plugin hides the original when the setting is turned off afterwards, or another account looks", async () => {
    const x = await plugin();
    x.api.plugin.start();
    const { call } = await x.type("A", "привет", "hello");
    call.answer(ID(1));
    await settle();
    x.settings.store.showOriginal = false;
    assert.doesNotMatch(x.view(x.row("A", ID(1), "hello")), /message\.youWrote/);
    x.settings.store.showOriginal = true;
    x.me = "other";
    assert.doesNotMatch(x.view(x.row("A", ID(1), "hello")), /message\.youWrote/);
    x.me = "me";
    assert.match(x.view(x.row("A", ID(1), "hello")), /message\.youWrote\s+привет/);
});

await check("the plugin's Flux handlers drop the original on an edit, a delete and a bulk delete, not on an embed", async () => {
    const x = await plugin();
    x.api.plugin.start();
    for (const n of [1, 2, 3]) {
        const { call } = await x.type("A", "typed " + n, "sent " + n);
        call.answer(ID(n));
    }
    await settle();
    x.api.plugin.flux.MESSAGE_UPDATE({ message: { id: ID(1), channel_id: "A", embeds: [{}] } });
    assert.match(x.view(x.row("A", ID(1), "sent 1")), /typed 1/);
    x.api.plugin.flux.MESSAGE_UPDATE({ message: { id: ID(1), channel_id: "A", content: "sent 1, edited" } });
    x.api.plugin.flux.MESSAGE_DELETE({ id: ID(2), channelId: "A" });
    x.api.plugin.flux.MESSAGE_DELETE_BULK({ ids: [ID(3)], channelId: "A" });
    for (const n of [1, 2, 3]) assert.doesNotMatch(x.view(x.row("A", ID(n), "sent " + n)), /message\.youWrote/, String(n));
});

await check("the plugin's stop puts sendMessage back and its start wraps it again", async () => {
    const x = await plugin();
    x.api.plugin.start();
    assert.notEqual(x.MessageActions.sendMessage, x.native);
    const { call } = await x.type("A", "привет", "hello");
    call.answer(ID(1));
    await settle();
    x.api.plugin.stop();
    assert.equal(x.MessageActions.sendMessage, x.native);
    assert.doesNotMatch(x.view(x.row("A", ID(1), "hello")), /message\.youWrote/);
    x.api.plugin.start();
    const again = await x.type("A", "пока", "bye");
    again.call.answer(ID(2));
    await settle();
    assert.match(x.view(x.row("A", ID(2), "bye")), /message\.youWrote\s+пока/);
});

await check("the plugin's send goes on unchanged when Show Original cannot work", async () => {
    const x = await plugin({ expectSend: () => { throw new Error("broken"); } });
    x.api.plugin.start();
    const { verdict, call } = await x.type("A", "привет", "hello");
    assert.equal(verdict, undefined);
    assert.equal(call.message.content, "hello");
    assert.deepEqual(x.notices, []);
});

await check("late ACK after edit followed by restoring text must not establish original", async () => {
    const x=await lab(); x.send("A", x.prepare("A", "orig", "hello"));
    x.m.sentEdited({id:ID(1),content:"edited"}); x.m.sentEdited({id:ID(1),content:"hello"});
    x.answer(x.calls[0],ID(1)); await settle();
    assert.equal(x.shown("A",ID(1),"hello"),undefined);
});
await check("late ACK after deletion cannot resurrect original even if MessageLogger retains the row", async () => {
    const x=await lab(); x.send("A", x.prepare("A", "orig", "hello"));
    x.m.forgetSent(ID(1)); x.answer(x.calls[0],ID(1)); await settle();
    assert.equal(x.shown("A",ID(1),"hello"),undefined);
});
await check("same parsed object re-armed before dispatch never picks later original for earlier send", async () => {
    const x=await lab(), a=x.prepare("A","first","hello");
    x.m.expectSend(a.message,a.options,{channelId:"A",userId:"me",original:"second",sent:"hello"});
    x.send("A",a);x.answer(x.calls[0],ID(1));await settle();
    assert.equal(x.shown("A",ID(1),"hello"),undefined);
});
await check("two operations claiming same ACK ID never overwrite original", async () => {
    const x=await lab();x.send("A",x.prepare("A","first","hello"));x.send("A",x.prepare("A","second","hello"));
    x.answer(x.calls[0],ID(1));await settle();x.answer(x.calls[1],ID(1));await settle();
    assert.equal(x.shown("A",ID(1),"hello"),undefined);
});
await check("an ACK received on another current account cannot become visible after switching back", async () => {
    const x=await lab(); let me="me";
    x.m.unwatchSends(); x.m.watchSends(x.holder,()=>me);
    x.send("A",x.prepare("A","orig","hello"));me="other";
    x.answer(x.calls[0],ID(1));await settle();me="me";
    assert.equal(x.shown("A",ID(1),"hello"),undefined);
});
await check("correlation metadata getters cannot block native send", async () => {
    const x=await lab();const sent=x.prepare("A","orig","hello");
    Object.defineProperty(sent.message,"content",{get(){throw new Error("fixture metadata unavailable")}});
    const result=x.send("A",sent);assert.equal(result,x.calls[0].promise);
});
await check("an outcome observer throwing never changes sending", async () => {
    const x=await lab();x.m.reportTo(()=>{throw new Error("observer trouble")});
    const a=x.prepare("A","orig","hello");const result=x.send("B",a);
    assert.equal(result,x.calls[0].promise);
});
await check("a throwing redraw cannot suppress other listeners or ACK diagnostics", async () => {
    const x=await lab(); let redraws=0;
    x.m.onLinkChange(ID(1),()=>{throw new Error("redraw");});
    x.m.onLinkChange(ID(1),()=>redraws++);
    x.send("A",x.prepare("A","orig","hello"));x.answer(x.calls[0],ID(1));await settle();
    assert.equal(redraws,1);assert.deepEqual(x.outcomes,["linked"]);
    assert.doesNotThrow(()=>x.m.sentEdited({id:ID(1),content:"changed"}));
    assert.equal(redraws,2);
});
await check("a throwing redraw never escapes delete or stop", async () => {
    const x=await lab(); let redraws=0;
    for (const n of [1,2]) {
        x.m.onLinkChange(ID(n),()=>{throw new Error("redraw");});
        x.m.onLinkChange(ID(n),()=>redraws++);
        x.send("A",x.prepare("A","orig","hello"));x.answer(x.calls.at(-1),ID(n));
    }
    await settle();
    assert.doesNotThrow(()=>x.m.forgetSent(ID(1)));
    assert.doesNotThrow(()=>x.m.unwatchSends());
    assert.equal(redraws,4); assert.equal(x.holder.sendMessage,x.native);
});
await check("an evicted original notifies the still-mounted accessory", async () => {
    const x=await lab();let redraws=0;
    x.m.onLinkChange(ID(1),()=>redraws++);
    for(let n=1;n<=101;n++){x.send("A",x.prepare("A","orig","hello"));x.answer(x.calls.at(-1),ID(n));}
    await settle();assert.equal(redraws,2);
    assert.equal(x.shown("A",ID(1),"hello"),undefined);
});
await check("if another plugin restored exactly native, restart reattaches once", async () => {
    const x=await lab();const ours=x.holder.sendMessage;
    x.holder.sendMessage=(...args)=>ours.apply(x.holder,args);
    x.m.unwatchSends(); x.holder.sendMessage=x.native;
    assert.equal(x.m.watchSends(x.holder),true);
    assert.notEqual(x.holder.sendMessage,x.native);
    x.send("A",x.prepare("A","orig","hello"));x.answer(x.calls[0],ID(1));await settle();
    assert.equal(x.shown("A",ID(1),"hello"),"orig");assert.equal(x.calls.length,1);
});
await check("a third ACK cannot revive an ID after two conflicting ACKs", async () => {
    const x=await lab();
    for (const label of ["first","second","third"]) {
        x.send("A",x.prepare("A",label,"hello"));x.answer(x.calls.at(-1),ID(1));await settle();
    }
    assert.equal(x.shown("A",ID(1),"hello"),undefined);
});
await check("conflicting ID across two channels invalidates both", async () => {
    const x=await lab();
    for(const channel of ["A","B"]){x.send(channel,x.prepare(channel,channel,"hello"));x.answer(x.calls.at(-1),ID(1));await settle();}
    assert.equal(x.shown("A",ID(1),"hello"),undefined);
    assert.equal(x.shown("B",ID(1),"hello"),undefined);
});
rmSync(work, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
