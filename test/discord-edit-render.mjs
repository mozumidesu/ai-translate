/*
 * AI Translate — the actual JSX accessory must never render an old translation
 * under a changed message, including before React's effects have run.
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
const first = source.indexOf("interface Shown");
const middle = source.indexOf("function languageName(");
const handlers = source.indexOf("function getMessageContent(");
const end = source.indexOf("const messageCtxPatch:");
assert.ok(first >= 0 && middle > first && handlers > middle && end > handlers);
const code = esbuild.transformSync(source.slice(first,middle) + source.slice(handlers,end), {
    loader:"tsx",jsxFactory:"h",jsxFragment:"Fragment"
}).code;
const create = new Function(
    "h","Fragment","useState","useEffect","UserStore","settings","Parser","cl","t",
    "TranslateIcon","CorrectIcon","ExplainIcon","MessageStore","literalBackslashes","languageName",
    code + "\nreturn { TranslationAccessory, showUnderMessage, sourceChanged, forgetTranslation };"
);
const render = (type, props, ...children) => ({type, props, children});
const api = create(render, Symbol("Fragment"), value => [typeof value === "function" ? value() : value, () => {}],
    () => {}, {getCurrentUser:()=>({id:"reader"})}, {use(){return this.store;},store:{showOriginal:false}},
    {parse:x=>x}, x=>x, x=>x, "translateIcon","correctIcon","explainIcon", {getMessage:()=>undefined}, x=>x, x=>x);
const message = (id, content) => ({id,content,channel_id:"chat",author:{id:"writer"}});
const flatten = tree => tree == null || tree === false ? "" : Array.isArray(tree) ? tree.map(flatten).join(" ") :
    typeof tree === "object" ? flatten(tree.children) : String(tree);
const view = m => flatten(api.TranslationAccessory({message:m}));
api.showUnderMessage("m",{text:"OLD ANSWER"},"old");
assert.match(view(message("m","old")), /OLD ANSWER/);
assert.match(view(message("m","edited")), /message\.edited/);
assert.doesNotMatch(view(message("m","edited")), /OLD ANSWER/);
assert.equal(view(message("different","new")), "");
api.sourceChanged({message:message("m","edited")});
assert.match(view(message("m","edited")), /message\.edited/);
assert.doesNotMatch(view(message("m","edited")), /OLD ANSWER/);
api.showUnderMessage("m",{text:"NEW ANSWER"},"edited");
assert.match(view(message("m","edited")), /NEW ANSWER/);
assert.doesNotMatch(view(message("m","edited")), /message\.edited/);
api.forgetTranslation("m", true);
assert.equal(view(message("m","edited")), "");
console.log("9 passed, 0 failed");
