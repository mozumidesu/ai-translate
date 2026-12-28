/*
 * Mount the actual message accessory in React DOM, using Vencord's real
 * SettingsStore and settings.use implementation from the checkout used by
 * test/imports.mjs. No Discord account, network, or provider in the fixture.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import React, { act, useEffect, useReducer, useState } from "react";
import { createRoot } from "react-dom/client";

const root = fileURLToPath(new URL("../", import.meta.url));
const esbuild = createRequire(import.meta.url)(process.env.ESBUILD ? resolve(root, process.env.ESBUILD) : "esbuild");
const vc = process.env.VENCORD || join(tmpdir(), "ai-translate-vencord");
const read = file => readFileSync(file, "utf8");
function slice(source, a, b) {
    const i = source.indexOf(a), j = source.indexOf(b, i);
    assert.ok(i >= 0 && j > i, a);
    return source.slice(i, j);
}
const vcSettings = read(join(vc, "src/api/Settings.ts"));
const storeModule = { exports: {} };
new Function("module", "exports", esbuild.transformSync(read(join(vc, "src/shared/SettingsStore.ts")), { loader: "ts", format: "cjs" }).code)(storeModule, storeModule.exports);
const { SettingsStore } = storeModule.exports;
const store = new SettingsStore({ plugins: { "AI Translate": { showOriginal: true, explain: true } } });
const subscriptions = new Set();
const add = store.addChangeListener.bind(store), remove = store.removeChangeListener.bind(store);
store.addChangeListener = (path, cb) => { assert.equal(path, "plugins.AI Translate.showOriginal"); subscriptions.add(cb); add(path, cb); };
store.removeChangeListener = (path, cb) => { subscriptions.delete(cb); remove(path, cb); };
const hookSource = slice(vcSettings, "export function useSettings(", "export function migratePluginSettings(")
    + slice(vcSettings, "export function definePluginSettings<", "type UseSettings<");
const makeSettings = new Function("SettingsStore", "Settings", "PlainSettings", "useEffect", "useReducer",
    esbuild.transformSync(hookSource.replaceAll("export function ", "function "), { loader: "ts" }).code + "\nreturn definePluginSettings({});");
const settings = makeSettings(store, store.store, store.plain, useEffect, useReducer);
settings.pluginName = "AI Translate";

const dom = new JSDOM("<main></main>");
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const work = mkdtempSync(join(tmpdir(), "ait-toggle-"));
const host = document.querySelector("main");
const mounted = createRoot(host);
const message = (n, content = "hello", author = "me") => ({ id: String(1400000000000000000n + BigInt(n)), channel_id: "A", content, author: { id: author } });
const a = message(1), b = message(2), foreign = message(3, "hello", "other"), correction = message(4, "I has a dog"), pending = message(5), unlinked = message(6);
let renders = 0, link;
try {
    esbuild.buildSync({ entryPoints: [join(root, "sent-link.ts")], bundle: true, platform: "node", format: "esm", outfile: join(work, "link.mjs"), logLevel: "silent" });
    link = await import(pathToFileURL(join(work, "link.mjs")).href);
    link.reportTo(() => {}, 1000);
    const calls = [];
    const actions = { sendMessage(channelId, typed, _ready, options) {
        return new Promise(resolve => calls.push({ channelId, typed, options, resolve }));
    } };
    assert.equal(link.watchSends(actions), true);
    function begin(row, typed) {
        const parsed = { content: row.content }, options = {};
        link.expectSend(parsed, options, { channelId: row.channel_id, userId: "me", original: typed, sent: row.content });
        actions.sendMessage(row.channel_id, parsed, undefined, options);
        const call = calls.at(-1);
        return () => call.resolve({ ok: true, status: 200, body: row });
    }
    async function acknowledge(row, typed) { begin(row, typed)(); await new Promise(r => setImmediate(r)); }
    const src = read(join(root, "index.tsx"));
    const body = esbuild.transformSync(slice(src, "interface Shown", "function languageName(")
        + slice(src, "function getMessageContent(", "// --- plugin ---"), { loader: "tsx", jsxFactory: "h", jsxFragment: "Fragment" }).code;
    const stubs = {
        h: React.createElement, Fragment: React.Fragment, useEffect, useState, settings,
        UserStore: { getCurrentUser: () => ({ id: "me" }) }, MessageStore: { getMessage: () => undefined },
        Parser: { parse: x => x }, cl: x => x, t: x => x, TranslateIcon: "i", CorrectIcon: "i", ExplainIcon: "i",
        literalBackslashes: x => x, languageName: x => x, ...link
    };
    const api = new Function(...Object.keys(stubs), body + "\nreturn { TranslationAccessory, showUnderMessage, rememberManualCorrection };")(...Object.values(stubs));
    // Counting the component itself (not parent renders) catches broad subscriptions.
    const counted = function Row({ row }) { renders++; return api.TranslationAccessory({ message: row }); };
    const rows = [a, b, a, foreign, correction, pending, unlinked];
    const view = (list = rows) => React.createElement(React.Fragment, null, ...list.map((row, i) =>
        React.createElement("div", { key: i, "data-row": i }, React.createElement(counted, { row }))));
    const shown = i => host.querySelector(`[data-row="${i}"]`).textContent;
    const originals = () => [shown(0), shown(1), shown(2)];
    const toggle = async value => { await act(async () => { settings.store.showOriginal = value; }); };
    let passed = 0;
    const pass = label => { passed++; console.log("PASS " + label); };

    await acknowledge(a, "original A");
    await acknowledge(b, "original B");
    await acknowledge(correction, "original under correction");
    api.showUnderMessage(foreign.id, { text: "incoming translation" }, foreign.content);
    api.rememberManualCorrection({ id: correction.id, channel: correction.channel_id, content: correction.content }, { parts: [{ text: "I have a dog", changed: true }], why: "fixture explanation" });
    await act(async () => mounted.render(view()));
    assert.deepEqual(originals(), ["message.youWrote original A", "message.youWrote original B", "message.youWrote original A"]);
    assert.match(shown(3), /incoming translation/);
    assert.match(shown(4), /I have a dog/);
    assert.equal(shown(5), "");
    assert.equal(shown(6), "");
    pass("two equal sent translations and a second view keep exact original IDs");

    const finish = begin(pending, "late original");
    await toggle(false);
    assert.deepEqual(originals(), ["", "", ""]);
    pass("OFF removes already-mounted originals without rebuilding message rows");
    assert.match(shown(3), /incoming translation/);
    assert.match(shown(4), /I have a dog/);
    pass("ordinary translation and manual AI Learn remain visible");

    await act(async () => { finish(); await new Promise(r => setImmediate(r)); });
    assert.equal(shown(5), "");
    pass("late ACK while OFF does not reveal text");
    await toggle(true);
    assert.deepEqual(originals(), ["message.youWrote original A", "message.youWrote original B", "message.youWrote original A"]);
    assert.equal(shown(5), "message.youWrote late original");
    assert.equal(shown(6), "");
    pass("ON restores only exact links, including a pending ACK, not unlinked rows");

    const before = renders;
    await act(async () => { for (let i = 0; i < 100; i++) settings.store.explain = i % 2 === 0; });
    assert.equal(renders, before);
    assert.equal(subscriptions.size, rows.length);
    pass("100 unrelated setting writes cause zero accessory renders");

    await act(async () => { for (let i = 0; i < 20; i++) settings.store.showOriginal = i % 2 === 0; });
    assert.deepEqual(originals(), ["", "", ""]);
    assert.equal(subscriptions.size, rows.length);
    pass("rapid toggles agree with final value and keep one subscription per mounted row");

    await act(async () => { link.sentEdited({ ...a, content: "edited" }); });
    await toggle(true);
    assert.deepEqual(originals(), ["", "message.youWrote original B", ""]);
    pass("editing an original while OFF prevents its revival");
    await act(async () => { link.forgetSent(b.id); });
    assert.equal(shown(1), "");
    pass("delete removes the exact linked original");

    await act(async () => mounted.render(view([pending])));
    assert.equal(shown(0), "message.youWrote late original");
    assert.equal(subscriptions.size, 1);
    await toggle(false);
    assert.equal(shown(0), "");
    pass("a recycled accessory follows the new message, not old subscriptions");

    await act(async () => mounted.unmount());
    assert.equal(subscriptions.size, 0);
    const after = renders;
    await toggle(true);
    assert.equal(renders, after);
    pass("unmount releases the setting subscription and subsequent toggles render nothing");
    console.log(`${passed} passed, 0 failed`);
} finally {
    if (host.firstChild) await act(async () => mounted.unmount());
    link?.unwatchSends();
    dom.window.close();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    delete globalThis.document;
    delete globalThis.window;
    rmSync(work, { recursive: true, force: true });
}
