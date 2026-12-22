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
    "collectContext", "isJustAName", "belowToTranslate", "shownTranslations", "wasCancelled", "MessageStore", "hideUnderMessage",
    body + "\nreturn {translateMessage, explainMessage, translateBelow, sourceChanged, forgetTranslation, invalidateTranslation}"
);

function harness(textById = { m: "old", n: "neighbour" }) {
    const results = [];
    const pending = [];
    const errors = [];
    const shown = new Map(), store = new Map();
    const request = (kind, deliver, items) => new Promise((resolve, reject) => {
        pending.push({ kind, items, finish: value => resolve(deliver(value)), reject });
    });
    const actions = createHandlers(
        kind => request(kind, text => ({ text })),
        (_channel, items, emit) => request("batch", text => {
            for (const { id } of items) emit(id, { text: text + ":" + id });
        }, items),
        (id, result, content) => { shown.set(id, { ...result, content }); results.push([id, result.text]); },
        error => errors.push(error.message),
        { getCurrentUser: () => ({ id: "reader" }) },
        () => "",
        () => false,
        (_channel, _id, alreadyShown) => Object.entries(textById).filter(([id]) => !alreadyShown(id)).map(([id, text]) => ({ id, text, author: "Other" })),
        shown,
        error => error.name === "AbortError",
        { getMessage: (_channel, id) => store.get(id) }, id => shown.delete(id)
    );
    return { actions, textById, results, pending, errors, shown, store };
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
console.log("\n" + passed + " passed, 0 failed");

// Exercise the actual accessory JSX before React effects run, too.
await import("./discord-edit-render.mjs");
