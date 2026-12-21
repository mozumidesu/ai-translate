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
    "collectContext", "isJustAName", "belowToTranslate", "shownTranslations", "wasCancelled",
    body + "\nreturn {translateMessage, explainMessage, translateBelow}"
);

function harness(textById = { m: "old", n: "neighbour" }) {
    const results = [];
    const pending = [];
    const errors = [];
    const request = (kind, deliver, items) => new Promise((resolve, reject) => {
        pending.push({ kind, items, finish: value => resolve(deliver(value)), reject });
    });
    const actions = createHandlers(
        kind => request(kind, text => ({ text })),
        (_channel, items, emit) => request("batch", text => {
            for (const { id } of items) emit(id, { text: text + ":" + id });
        }, items),
        (id, result) => results.push([id, result.text]),
        error => errors.push(error.message),
        { getCurrentUser: () => ({ id: "reader" }) },
        () => "",
        () => false,
        () => Object.entries(textById).map(([id, text]) => ({ id, text, author: "Other" })),
        new Map(),
        error => error.name === "AbortError"
    );
    return { actions, textById, results, pending, errors };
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
console.log("\n" + passed + " passed, 0 failed");
