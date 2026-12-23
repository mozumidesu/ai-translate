/*
 * AI Translate — late answers must not replace a newer result in Discord.
 * Only the actual Discord action handlers are loaded. Every provider request
 * is a promise the test can settle in any order; no network or keys are used.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { isAbsolute, resolve } from "node:path";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const compiler = process.env.ESBUILD;
const esbuild = require(compiler ? (isAbsolute(compiler) ? compiler : resolve(root, compiler)) : "esbuild");
const source = readFileSync(new URL("../index.tsx", import.meta.url), "utf8");
const first = source.indexOf("function getMessageContent(");
const last = source.indexOf("const messageCtxPatch:");
assert.ok(first >= 0 && last > first, "Discord message actions moved; update the test boundary");
const body = esbuild.transformSync(source.slice(first, last), { loader: "ts" }).code;
const createHandlers = new Function(
    "translate", "translateBatch", "showUnderMessage", "notify", "UserStore",
    "collectContext", "explanationIdentity", "translationIdentity", "isJustAName", "belowToTranslate", "shownTranslations", "wasCancelled", "MessageStore", "hideUnderMessage",
    body + "\nreturn {translateMessage, explainMessage, translateBelow, sourceChanged, forgetTranslation, invalidateTranslation}"
);

function harness(textById = { m: "old", n: "neighbour" }) {
    const results = [];
    const identity = { model: "fixture-model", context: "" };
    const pending = [];
    const errors = [];
    const shown = new Map(), store = new Map();
    const request = (kind, deliver, items, emit) => new Promise((resolve, reject) => {
        pending.push({ kind, items, emit, finish: value => resolve(deliver(value)), complete: () => resolve(), reject });
    });
    const actions = createHandlers(
        kind => request(kind, text => ({ text })),
        (_channel, items, emit) => request("batch", text => {
            for (const { id } of items) emit(id, { text: text + ":" + id });
        }, items, emit),
        (id, result, content) => { shown.set(id, { ...result, content }); results.push([id, result.text]); },
        error => errors.push(error.message),
        { getCurrentUser: () => ({ id: "reader" }) },
        () => identity.context,
        (content, context) => JSON.stringify([content, context, identity.model]),
        (content, context, mine = false) => JSON.stringify([content, context, identity.model, mine]),
        () => false,
        (_channel, _id, alreadyShown) => Object.entries(textById).filter(([id]) => !alreadyShown(id)).map(([id, text]) => ({ id, text, author: "Other" })),
        shown,
        error => error.name === "AbortError",
        { getMessage: (_channel, id) => store.get(id) }, id => shown.delete(id)
    );
    return { actions, textById, results, pending, errors, shown, store, identity };
}

const message = content => ({ id: "m", channel_id: "chat", content, author: { id: "other", username: "Other" } });
let passed = 0;
async function check(name, run) {
    await run();
    passed++;
    console.log("PASS " + name);
}

for (const older of ["translateMessage", "explainMessage", "translateBelow"]) {
    for (const newer of ["translateMessage", "explainMessage"]) {
        await check(older + " cannot replace newer " + newer, async () => {
            const { actions, pending, results } = harness();
            const one = actions[older](message("old"));
            const two = actions[newer](message("edited"));
            assert.equal(pending.length, 2);
            pending[1].finish("new");
            await two;
            pending[0].finish("old");
            await one;
            const expected = [["m", "new"]];
            if (older === "translateBelow") expected.push(["n", "old:n"]);
            assert.deepEqual(results, expected);
        });
    }
}
await check("A → B → A reuses the pending answer to the last click", async () => {
    const { actions, pending, results } = harness();
    const a = actions.translateMessage(message("A"));
    const b = actions.translateMessage(message("B"));
    await actions.translateMessage(message("A"));
    assert.equal(pending.length, 2);
    pending[1].finish("B");
    await b;
    pending[0].finish("A");
    await a;
    assert.deepEqual(results, [["m", "A"]]);
});
await check("clicking one incoming message during a batch reuses its pending result", async () => {
    const { actions, pending, results } = harness();
    const batch = actions.translateBelow(message("old"));
    const single = actions.translateMessage(message("old"));
    assert.equal(pending.length, 1, "duplicate individual provider work");
    await single;
    pending[0].finish("batch"); await batch;
    assert.deepEqual(results, [["m", "batch:m"], ["n", "batch:n"]]);
});
await check("explaining and then selecting translation again reuses the pending batch", async () => {
    const { actions, pending, results } = harness();
    const batch = actions.translateBelow(message("old"));
    const explain = actions.explainMessage(message("old"));
    const incoming = actions.translateMessage(message("old"));
    assert.equal(pending.length, 2);
    await incoming;
    pending[1].finish("explanation"); await explain;
    pending[0].finish("batch"); await batch;
    assert.deepEqual(results, [["m", "batch:m"], ["n", "batch:n"]]);
});
await check("a failed batch releases an individual retry for the same text", async () => {
    const { actions, pending, errors, results } = harness();
    const batch = actions.translateBelow(message("old"));
    await actions.translateMessage(message("old"));
    pending[0].reject(new Error("unavailable")); await batch;
    assert.deepEqual(errors, ["unavailable"]);
    const retry = actions.translateMessage(message("old"));
    assert.equal(pending.length, 2);
    pending[1].finish("retry"); await retry;
    assert.deepEqual(results, [["m", "retry"]]);
});
await check("a completed batch item releases its pending entry before other items finish", async () => {
    const { actions, pending, results } = harness();
    const batch = actions.translateBelow(message("old"));
    const explain = actions.explainMessage(message("old"));
    pending[0].emit("m", { text: "early batch" });
    const incoming = actions.translateMessage(message("old"));
    assert.equal(pending.length, 3, "finished batch item was retained as pending");
    pending[2].finish("fresh"); await incoming;
    pending[1].finish("explanation"); await explain;
    // The artificial batch emits m a second time on finish; its old request is no longer current.
    pending[0].finish("batch"); await batch;
    assert.deepEqual(results, [["m", "fresh"], ["n", "batch:n"]]);
});
await check("a batch adopts a same-text single pending before a different latest click", async () => {
    const { actions, pending, results } = harness();
    const a = actions.translateMessage(message("old"));
    const b = actions.explainMessage(message("edited"));
    const batch = actions.translateBelow(message("old"));
    assert.deepEqual(pending[2].items.map(({ id }) => id), ["n"]);
    pending[1].finish("obsolete explain"); await b;
    pending[0].finish("reused"); await a;
    pending[2].finish("batch"); await batch;
    assert.deepEqual(results, [["m", "reused"], ["n", "batch:n"]]);
});
await check("explicit click on silently skipped batch item gets one single translation", async () => {
    const { actions, pending, results } = harness();
    const batch = actions.translateBelow(message("old"));
    await actions.translateMessage(message("old"));
    await actions.translateMessage(message("old"));
    assert.equal(pending.length, 1);
    pending[0].emit("n", { text: "batch:n" }); pending[0].complete();
    await Promise.resolve(); await Promise.resolve();
    assert.equal(pending.length, 2, "explicit click lost on batch skip");
    pending[1].finish("single"); await batch;
    assert.deepEqual(results, [["n", "batch:n"], ["m", "single"]]);
});
await check("skipped batch item without explicit click does not create an individual request", async () => {
    const { actions, pending, results } = harness();
    const batch = actions.translateBelow(message("old"));
    pending[0].emit("n", { text: "batch:n" }); pending[0].complete(); await batch;
    assert.equal(pending.length, 1);
    assert.deepEqual(results, [["n", "batch:n"]]);
});
await check("an explicit skipped click superseded by explanation does not fall back", async () => {
    const { actions, pending, results } = harness();
    const batch = actions.translateBelow(message("old")); await actions.translateMessage(message("old"));
    const explain = actions.explainMessage(message("old"));
    pending[0].emit("n", { text: "batch:n" }); pending[0].complete(); await batch;
    assert.equal(pending.length, 2); pending[1].finish("explain"); await explain;
    assert.deepEqual(results, [["n", "batch:n"], ["m", "explain"]]);
});
await check("a deleted or edited skipped clicked item does not fall back", async () => {
    for (const edit of [false,true]) {
        const { actions, pending, results } = harness();
        const batch=actions.translateBelow(message("old"));await actions.translateMessage(message("old"));
        if(edit) actions.sourceChanged({message:message("changed")}); else actions.forgetTranslation("m",true);
        pending[0].emit("n", {text:"batch:n"});pending[0].complete();await batch;
        assert.equal(pending.length,1);assert.deepEqual(results.filter(x=>x[0]==="m" && x[1]),[]);
    }
});
await check("a batch preserves an individual request for the same text", async () => {
    const { actions, pending, results } = harness();
    const a = actions.explainMessage(message("old"));
    const b = actions.translateBelow(message("old"));
    assert.deepEqual(pending[1].items.map(({ id }) => id), ["n"]);
    pending[1].finish("batch");
    await b;
    pending[0].finish("explain");
    await a;
    assert.deepEqual(results, [["n", "batch:n"], ["m", "explain"]]);
});
await check("a batch supersedes an explanation of edited text", async () => {
    const { actions, pending, results, textById } = harness();
    const a = actions.explainMessage(message("old"));
    textById.m = "edited";
    const b = actions.translateBelow(message("edited"));
    assert.deepEqual(pending[1].items.map(({ text }) => text), ["edited", "neighbour"]);
    pending[1].finish("batch");
    await b;
    pending[0].finish("old");
    await a;
    assert.deepEqual(results, [["m", "batch:m"], ["n", "batch:n"]]);
});
for (const older of ["translateBelow", "explainMessage"]) {
    await check(older + " does not notify about a superseded failure", async () => {
        const { actions, pending, errors } = harness({ m: "old" });
        const a = actions[older](message("old"));
        const b = actions.translateMessage(message("edited"));
        pending[1].finish("new");
        await b;
        pending[0].reject(new Error("stale"));
        await a;
        assert.deepEqual(errors, []);
    });
}
await check("a current batch failure is reported once and is retryable", async () => {
    const { actions, pending, errors } = harness();
    const a = actions.translateBelow(message("old"));
    await actions.translateBelow(message("old"));
    assert.equal(pending.length, 1);
    pending[0].reject(new Error("live"));
    await a;
    assert.deepEqual(errors, ["live"]);
    const b = actions.translateBelow(message("old"));
    assert.equal(pending.length, 2);
    pending[1].finish("retry");
    await b;
});
await check("a cancelled batch does not notify and can be retried", async () => {
    const { actions, pending, errors } = harness();
    const a = actions.translateBelow(message("old"));
    pending[0].reject(new DOMException("cancelled", "AbortError"));
    await a;
    assert.deepEqual(errors, []);
    const b = actions.translateBelow(message("old"));
    assert.equal(pending.length, 2);
    pending[1].finish("retry");
    await b;
});

for (const kind of ["translateMessage", "explainMessage", "translateBelow"]) {
    await check(kind + " ignores a response after the author edits without another click", async () => {
        const {actions, pending, shown, store} = harness();
        const p = actions[kind](message("old"));
        store.set("m", message("edited"));
        actions.sourceChanged({message: message("edited")});
        assert.deepEqual(shown.get("m"), {text:"", stale:true, content:"edited"});
        pending[0].finish("old");
        await p;
        assert.equal(shown.get("m").stale, true);
        assert.equal(shown.get("m").text, "");
        if(kind === "translateBelow") assert.equal(shown.get("n").text, "old:n");
    });
    await check(kind + " ignores a failure after an edit without another click", async () => {
        const {actions, pending, shown, errors} = harness({m:"old"});
        const p = actions[kind](message("old"));
        actions.sourceChanged({message:message("edited")});
        pending[0].reject(new Error("old error")); await p;
        assert.equal(shown.get("m").stale,true);
        assert.deepEqual(errors,[]);
    });
}
await check("completed translation is replaced by notice and retry replaces notice", async () => {
    const {actions,pending,shown} = harness();
    const p = actions.translateMessage(message("old"));
    pending[0].finish("translated"); await p;
    actions.sourceChanged({message:message("edited")});
    assert.deepEqual(shown.get("m"), {text:"",stale:true,content:"edited"});
    const q = actions.translateMessage(message("edited"));
    pending[1].finish("new"); await q;
    assert.deepEqual(shown.get("m"), {text:"new",content:"edited"});
});
await check("embed-only update and unavailable store do not invalidate", async () => {
    const {actions,pending,shown} = harness();
    const p = actions.translateMessage(message("old"));
    actions.sourceChanged({message:{id:"m", channel_id:"chat", embeds:[]}});
    pending[0].finish("translated"); await p;
    assert.equal(shown.get("m").text,"translated");
    actions.sourceChanged({message:message("old")});
    assert.equal(shown.get("m").text,"translated");
});
await check("message store detects an edit missed by Flux", async () => {
    const {actions,pending,shown,store} = harness();
    const p = actions.translateMessage(message("old"));
    store.set("m",message("edited"));
    pending[0].finish("old"); await p;
    assert.deepEqual(shown.get("m"), {text:"",stale:true,content:"edited"});
});
await check("forwarded snapshots change effective content", async () => {
    const {actions,pending,shown} = harness();
    const msg = {...message(""),messageSnapshots:[{message:{content:"old"}}]};
    const p = actions.translateMessage(msg);
    actions.sourceChanged({message:{...message(""),message_snapshots:[{message:{content:"edited"}}]}});
    pending[0].finish("old"); await p;
    assert.equal(shown.get("m").content,"edited");
    assert.equal(shown.get("m").stale,true);
});
await check("delete forgets the result and outstanding request without notice", async () => {
    const {actions,pending,shown,errors} = harness();
    const p = actions.translateMessage(message("old"));
    actions.forgetTranslation("m");
    pending[0].finish("old"); await p;
    assert.equal(shown.has("m"),false); assert.deepEqual(errors,[]);
});
await check("edit A → B → A before retry does not reuse obsolete request", async () => {
    const {actions,pending,shown} = harness();
    const p = actions.translateMessage(message("A"));
    actions.sourceChanged({message:message("B")});
    actions.sourceChanged({message:message("A")});
    const q = actions.translateMessage(message("A"));
    assert.equal(pending.length,2);
    pending[0].finish("obsolete"); await p;
    assert.equal(shown.get("m").stale,true);
    pending[1].finish("new"); await q;
    assert.equal(shown.get("m").text,"new");
});
await check("translate below can refresh a stale notice", async () => {
    const {actions,pending,shown,textById} = harness();
    const p = actions.translateMessage(message("old"));
    pending[0].finish("old"); await p;
    actions.sourceChanged({message:message("edited")}); textById.m = "edited";
    const q = actions.translateBelow(message("edited"));
    assert.deepEqual(pending[1].items.map(x=>x.id),["m","n"]);
    pending[1].finish("new"); await q;
    assert.equal(shown.get("m").text,"new:m");
});

await check("empty edited text hides the previous result without a retry notice", async () => {
    const {actions,pending,shown,store} = harness();
    const p = actions.translateMessage(message("old"));
    pending[0].finish("translated"); await p;
    // The subscriber runs first, the MessageStore catches up within dispatch.
    store.set("m",message("old"));
    actions.sourceChanged({message:message("")});
    store.set("m",message(""));
    await Promise.resolve();
    assert.equal(shown.has("m"),false);
});
await check("empty edit works when the store handler runs before the subscriber", async () => {
    const {actions,pending,shown,store} = harness();
    const p = actions.translateMessage(message("old"));
    store.set("m",message(""));
    actions.sourceChanged({message:message("")});
    await Promise.resolve();
    pending[0].finish("old"); await p;
    assert.equal(shown.has("m"),false);
});
await check("empty partial forwarded update uses snapshots after dispatch", async () => {
    const {actions,pending,shown,store} = harness();
    const forwarded={...message(""),messageSnapshots:[{message:{content:"old"}}]};
    const p=actions.translateMessage(forwarded);
    store.set("m",forwarded);
    actions.sourceChanged({message:message("")});
    await Promise.resolve();
    pending[0].finish("translated"); await p;
    assert.equal(shown.get("m").text,"translated");
});
await check("later text edit supersedes an empty queued partial event", async () => {
    const {actions,pending,shown,store} = harness();
    const p=actions.translateMessage(message("old"));
    actions.sourceChanged({message:message("")});
    actions.sourceChanged({message:message("new")});
    store.set("m",message("new"));
    await Promise.resolve();
    pending[0].finish("old"); await p;
    assert.deepEqual(shown.get("m"),{text:"",stale:true,content:"new"});
});
await check("normal delete preserves completed MessageLogger result, actual delete clears it", async () => {
    const {actions,pending,shown} = harness();
    const p=actions.translateMessage(message("old"));
    pending[0].finish("translated"); await p;
    actions.forgetTranslation("m");
    assert.equal(shown.get("m").text,"translated");
    actions.forgetTranslation("m",true);
    assert.equal(shown.has("m"),false);
});
await check("absent content and snapshots is a no-op even with store loaded", async () => {
    const {actions,pending,shown,store} = harness();
    const p=actions.translateMessage(message("old"));
    pending[0].finish("translated"); await p;
    store.set("m",message("old"));
    actions.sourceChanged({message:{id:"m",channel_id:"chat",embeds:[{}]}});
    await Promise.resolve();
    assert.equal(shown.get("m").text,"translated");
});
await check("repeated Explain uses one request for the current snapshot", async () => {
    const { actions, pending, results, shown } = harness();
    const first = actions.explainMessage(message("old"));
    const second = actions.explainMessage(message("old"));
    assert.equal(pending.length, 1, "duplicate explanation");
    await second;
    pending[0].finish("explanation"); await first;
    assert.deepEqual(results, [["m", "explanation"]]);
    assert.equal(shown.get("m").explained, true);
});
await check("Explain → Translate → Explain adopts the pending explanation", async () => {
    const { actions, pending, results } = harness();
    const first = actions.explainMessage(message("old"));
    const second = actions.translateMessage(message("old"));
    await actions.explainMessage(message("old"));
    assert.deepEqual(pending.map(one => one.kind), ["explain", "received"]);
    pending[1].finish("translation"); await second;
    pending[0].finish("explanation"); await first;
    assert.deepEqual(results, [["m", "explanation"]]);
});
await check("an edit invalidates pending Explain even if the original text returns", async () => {
    const { actions, pending, shown, store } = harness();
    const first = actions.explainMessage(message("old"));
    store.set("m", message("changed")); actions.sourceChanged({ message: message("changed") });
    store.set("m", message("old")); actions.sourceChanged({ message: message("old") });
    const newRead = actions.explainMessage(message("old"));
    assert.equal(pending.length, 2);
    pending[0].finish("obsolete"); await first;
    assert.equal(shown.get("m")?.stale, true);
    pending[1].finish("current"); await newRead;
    assert.equal(shown.get("m").text, "current");
});
await check("a failed repeated Explain reports once and allows a retry", async () => {
    const { actions, pending, errors, shown } = harness();
    const first = actions.explainMessage(message("old"));
    const second = actions.explainMessage(message("old"));
    assert.equal(pending.length, 1);
    await second;
    pending[0].reject(new Error("failure")); await first;
    assert.deepEqual(errors, ["failure"]);
    const retry = actions.explainMessage(message("old"));
    assert.equal(pending.length, 2);
    pending[1].finish("retried"); await retry;
    assert.equal(shown.get("m").text, "retried");
});
await check("deleted Explanation cannot be adopted by a later click", async () => {
    const { actions, pending, results } = harness();
    const first = actions.explainMessage(message("old"));
    actions.forgetTranslation("m", true);
    const second = actions.explainMessage(message("old"));
    assert.equal(pending.length, 2);
    pending[0].finish("obsolete"); await first;
    pending[1].finish("current"); await second;
    assert.deepEqual(results, [["m", "current"]]);
});
for (const changed of ["model", "context"]) {
    await check("Explain does not adopt a pending result after changing " + changed, async () => {
        const { actions, pending, results, identity } = harness();
        const first = actions.explainMessage(message("old"));
        identity[changed] = "changed";
        const second = actions.explainMessage(message("old"));
        assert.equal(pending.length, 2);
        pending[0].finish("obsolete"); await first;
        pending[1].finish("current"); await second;
        assert.deepEqual(results, [["m", "current"]]);
    });
}
for (const changed of ["model", "context"]) {
    await check("Translate uses a fresh route when " + changed + " has changed", async () => {
        const { actions, pending, results, identity } = harness();
        const first = actions.translateMessage(message("old"));
        identity[changed] = "changed";
        const second = actions.translateMessage(message("old"));
        assert.equal(pending.length, 2);
        pending[0].finish("obsolete"); await first;
        pending[1].finish("current"); await second;
        assert.deepEqual(results, [["m", "current"]]);
    });
}
await check("a changed model makes Translate independent of a pending batch item", async () => {
    const { actions, pending, results, identity } = harness();
    const batch = actions.translateBelow(message("old"));
    identity.model = "changed";
    const single = actions.translateMessage(message("old"));
    assert.deepEqual(pending.map(one=>one.kind), ["batch", "received"]);
    pending[1].finish("current"); await single;
    pending[0].finish("old-batch"); await batch;
    assert.deepEqual(results, [["m", "current"], ["n", "old-batch:n"]]);
});
await check("a new-model batch does not skip an old-model pending single", async () => {
    const { actions, pending, results, identity } = harness();
    const single = actions.translateMessage(message("old"));
    identity.model = "changed";
    const batch = actions.translateBelow(message("old"));
    assert.deepEqual(pending.map(one=>one.kind), ["received", "batch"]);
    assert.deepEqual(pending[1].items.map(item=>item.id), ["m","n"]);
    pending[0].finish("obsolete"); await single;
    pending[1].finish("current"); await batch;
    assert.deepEqual(results, [["m", "current:m"], ["n", "current:n"]]);
});
console.log("\n" + passed + " passed, 0 failed");

// Exercise the actual accessory JSX before React effects run, too.
await import("./discord-edit-render.mjs");
