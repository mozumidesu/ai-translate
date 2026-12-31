/*
 * AI Translate — what a person sees, as far as it can be checked without Discord.
 *
 * Every string in all sixteen languages, the names a provider goes by, the
 * minus that must not take the last backup away, the echo of what somebody
 * typed, the two headings Vencord draws in English over the plugin's settings,
 * updating a copy that lives in a browser tab, and the build a support report
 * names, the same way from every kind of copy. The React that draws them is
 * not here; what it is handed is.
 *
 * Run it from the plugin folder:  node test/interface.mjs
 * It needs esbuild, exactly as test/prompts.mjs does.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { createRequire } from "module";
import { tmpdir } from "os";
import { join } from "path";

const WHERE = [process.env.ESBUILD, "esbuild", `${process.env.HOME}/tools/node_modules/esbuild`]
    .filter(Boolean)
    .flatMap(where => [where, `${where}/lib/main.js`]);

let esbuild;
for (const candidate of WHERE) {
    try {
        esbuild = await import(candidate);
        break;
    } catch {
        // Try the next one.
    }
}
if (!esbuild) {
    console.error("No esbuild. Install one and point ESBUILD at it.");
    process.exit(2);
}

const here = new URL(".", import.meta.url).pathname;
const plugin = join(here, "..");
const out = await mkdtemp(join(tmpdir(), "ai-translate-interface-"));

let pass = 0, fail = 0;

function check(name, ok, detail) {
    ok ? pass++ : fail++;
    console.log(ok ? "PASS" : "FAIL", name);
    if (!ok && detail !== undefined) console.log("       ", detail);
}

await esbuild.build({
    stdin: {
        contents: `export { useHost } from "./core/host";\n`
            + `export { t } from "./core/locales";\n`
            + `export { canRemove, keyHeading, providerLabel, providerName } from "./core/slots";\n`
            + `export { literalBackslashes } from "./core/keep";\n`
            + `export { localizeHeadings } from "./ui/ModalHeadings";\n`
            + `export { outgoingChannel } from "./web/intercept";\n`,
        resolveDir: plugin,
        loader: "ts"
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: join(out, "ui.mjs"),
    logLevel: "error"
});

const { useHost, t, canRemove, keyHeading, providerLabel, providerName,
    literalBackslashes, localizeHeadings, outgoingChannel } = await import(join(out, "ui.mjs"));

let locale = "en";

useHost({
    config: () => ({ locale }),
    set: () => { },
    recent: () => [],
    meId: () => undefined,
    notice: () => { }
});

// --- the Discord chat-bar tooltip reports auto-translation, not the plugin's whole state ---
{
    const source = await readFile(join(plugin, "index.tsx"), "utf8");
    const from = source.indexOf("const AiTranslateChatBarIcon:");
    const to = source.indexOf("// --- message accessory ---", from);
    const code = esbuild.transformSync(source.slice(from, to), { loader: "tsx", jsxFactory: "jsx" }).code;
    let mode = "perChannel", enabledChannels = "";
    const settings = { use: () => ({ mode, enabledChannels }) };
    const render = new Function("settings", "t", "ChatBarButton", "TranslateIcon", "cl", "jsx",
        code + "\nreturn AiTranslateChatBarIcon;")(settings, t, () => {}, () => {}, () => "",
        (component, props) => props);
    const tooltip = () => render({ channel: { id: "chat" }, isAnyChat: true }).tooltip;
    locale = "ru";
    check("the Russian tooltip identifies the auto-translation state and toggle",
        tooltip() === "Автоперевод выключен · ЛКМ: панель · ПКМ: вкл./выкл.", tooltip());
    enabledChannels = "chat";
    check("the enabled Russian tooltip is concise", tooltip() === "Автоперевод включён · ЛКМ: панель · ПКМ: вкл./выкл.", tooltip());
    mode = "always"; enabledChannels = "";
    check("global mode never promises a per-chat toggle", tooltip() === "Автоперевод во всех чатах · ЛКМ: панель", tooltip());
    for (const language of ["en", "ru", "uk", "ro", "de", "es", "fr", "pt", "ja", "zh", "th", "vi", "tr", "id", "ar", "ko"]) {
        locale = language;
        check(`global tooltip in ${language} uses the dedicated localized string`, tooltip() === t("button.always") && tooltip() !== "button.always", tooltip());
    }
    locale = "en";
}

// --- every string, in every language ---
//
// Missing keys fall back to English, which is why nothing else notices one:
// a partial translation is safe, and so is a forgotten one. Read from the
// source rather than from t(), which would hand English back for the gap.

const source = await readFile(join(plugin, "core/locales.ts"), "utf8");
const blocks = {};

for (const block of source.matchAll(/^const (\w+): Strings = \{\n([\s\S]*?)\n\};$/gm))
    blocks[block[1]] = [...block[2].matchAll(/^ *"([^"]+)": "(.*)",?$/gm)].map(m => [m[1], m[2]]);

const LANGUAGES = ["en", "ru", "uk", "ro", "de", "es", "fr", "pt", "ja", "zh", "th", "vi", "tr", "id", "ar", "ko"];
const englishKeys = new Set((blocks.en ?? []).map(([key]) => key));

check("all sixteen languages are in the file", LANGUAGES.every(l => blocks[l]), Object.keys(blocks).join(" "));

for (const lang of LANGUAGES.filter(l => blocks[l])) {
    const keys = blocks[lang].map(([key]) => key);
    const missing = [...englishKeys].filter(key => !keys.includes(key));
    const extra = keys.filter(key => !englishKeys.has(key));
    const empty = blocks[lang].filter(([, value]) => !value.trim()).map(([key]) => key);

    check(`${lang}: has every string English has, and no other`,
        !missing.length && !extra.length && keys.length === new Set(keys).size,
        `missing ${missing} extra ${extra}`);
    check(`${lang}: none of them is empty`, !empty.length, empty.join(" "));
}

// A placeholder lost in translation prints as the braces.
for (const lang of LANGUAGES.filter(l => blocks[l])) {
    const lost = blocks[lang].filter(([key, value]) => {
        const want = (blocks.en.find(([k]) => k === key)?.[1].match(/\{\w+\}/g) ?? []).sort().join();
        return (value.match(/\{\w+\}/g) ?? []).sort().join() !== want;
    }).map(([key]) => key);

    check(`${lang}: every {placeholder} is where English has it`, !lost.length, lost.join(" "));
}

// --- Logs ---
//
// The button and the window it opens were "Logs" in all sixteen, and the error
// that sends a person there named the button in English as well. The error has
// to name the button the way it now reads, or it points at something that is
// not on the page.

const word = (lang, key) => blocks[lang].find(([k]) => k === key)?.[1];

for (const lang of LANGUAGES.filter(l => l !== "en" && blocks[l])) {
    check(`${lang}: the Logs button is not left in English`, word(lang, "logs.open") !== "Logs");
    check(`${lang}: its window is called what the button is`, word(lang, "logs.title") === word(lang, "logs.open"));
    check(`${lang}: the error that sends a person there names it`,
        word(lang, "error.unknown").includes(word(lang, "logs.open")),
        word(lang, "error.unknown"));
}

// --- the two headings Vencord draws ---

for (const lang of LANGUAGES.filter(l => l !== "en" && blocks[l])) {
    check(`${lang}: Authors and Settings are put into its language`,
        word(lang, "modal.authors") !== "Authors" && word(lang, "modal.settings") !== "Settings");
}

// --- what a provider is called ---

locale = "en";
check("the provider with an address of its own reads \"Other\"", providerLabel("openai", true) === "Other", providerLabel("openai", true));
check("in a backup's list too", providerLabel("openai") === "Other");
check("its key is headed \"API key — Other\"", keyHeading("openai") === "API key — Other", keyHeading("openai"));
check("another provider's key is headed with its name", keyHeading("groq") === "API key — Groq", keyHeading("groq"));
check("advice stays on the first provider only",
    providerLabel("groq", true) === "Groq (recommended)" && providerLabel("groq") === "Groq");
check("what Other takes is said under its address, with the example addresses",
    /OpenAI-compatible/.test(t("baseUrl.desc")) && t("baseUrl.desc").includes("https://openrouter.ai/api/v1"), t("baseUrl.desc"));

// "Other did not accept this key" names nobody, and two slots can each have an Other.
const NAMED_BY_HOST = [
    ["https://openrouter.ai/api/v1", "openrouter.ai"],
    [" https://api.deepseek.com \n", "api.deepseek.com"],
    ["http://user:secret@LOCALHOST:11434/v1", "localhost"],
    ["https://[::1]:8080/v1", "[::1]"]
];
for (const [address, host] of NAMED_BY_HOST)
    check(`in a sentence Other is called by its address's host: ${host}`, providerName("openai", address) === host, providerName("openai", address));
check("and by its label while there is no address to name it by",
    providerName("openai") === "Other" && providerName("openai", "openrouter.ai/api/v1") === "Other", providerName("openai", "openrouter.ai/api/v1"));
check("another provider keeps its name whatever address its slot holds",
    providerName("groq", "https://openrouter.ai/api/v1") === "Groq" && providerName("anthropic") === "Anthropic Claude");

locale = "ru";
check("in Russian the key heading follows the same pattern", keyHeading("openai") === "Ключ API — Другой", keyHeading("openai"));
check("and Other is still called by its host", providerName("openai", "https://openrouter.ai/api/v1") === "openrouter.ai");
locale = "en";

// --- the minus ---

check("the first provider has no minus", !canRemove(2, 0) && !canRemove(5, 0));
check("the one backup the page shows has none either: it is switched off with None", !canRemove(2, 1));
check("with two backups each can go", canRemove(3, 1) && canRemove(3, 2));
check("and with the most there is room for", [1, 2, 3, 4].every(at => canRemove(5, at)));

// --- the echo of what was typed ---
//
// Discord drops a backslash in front of a mark, or of a letter outside A to Z.
// This is its own rule, so that the echo can be checked against it.

const discord = text => text.replace(/\\([^0-9A-Za-z\s])/g, "$1");

const typed = "\\WoW\\, ещё вечер";
check("without the fix, Discord eats the closing backslash of \\WoW\\,", discord(typed) === "\\WoW, ещё вечер");
check("the echo of \\WoW\\, shows both backslashes", discord(literalBackslashes(typed)) === typed, literalBackslashes(typed));

for (const [name, text] of [
    ["a phrase kept in Russian", "\\привет\\ мир"],
    ["escaped marks are shown, not obeyed", "\\*word\\* and \\_this\\_"],
    ["two backslashes in a row are two", "a \\\\ b"],
    ["a shrug", "¯\\_(ツ)_/¯"],
    ["raised arms", "\\o/ yes"],
    ["a line kept whole", "one\n\\this line stays"],
    ["an emoji code is not turned into an emoji", "\\:smile:"],
    ["a backslash at the very end", "end\\"],
    ["nothing to change", "no backslashes here"]
]) check(`the echo shows what was typed: ${name}`, discord(literalBackslashes(text)) === text, literalBackslashes(text));

check("an escaped star is not left to start italics", literalBackslashes("\\*a\\*") === "\\\\\\*a\\\\\\*", literalBackslashes("\\*a\\*"));
check("a mention after a backslash is left for Discord to draw",
    literalBackslashes("\\<@123> hi") === "\\\\<@123> hi", literalBackslashes("\\<@123> hi"));
check("code is shown as it is, backslashes and all",
    literalBackslashes("`C:\\dir` and ```\na\\b\n``` x") === "`C:\\dir` and ```\na\\b\n``` x");
check("text between code is still put right",
    literalBackslashes("`a\\b` \\x\\!") === "`a\\b` \\\\x\\\\\\!", literalBackslashes("`a\\b` \\x\\!"));

// --- an edit goes out as typed ---
//
// Editing is how a slightly wrong translation is put right by hand, so an
// edit is never translated, in a chat with auto-translation on as well: the
// desktop has no hook for it, and the browser lets its request through.

check("an edited message is not translated on the desktop",
    !/onBeforeMessageEdit\s*:/.test(await readFile(join(plugin, "index.tsx"), "utf8")));
check("nor in a browser, where it goes to the message's own address",
    ["PATCH", "PUT"].every(how => outgoingChannel(how, "https://discord.com/api/v9/channels/123/messages/456") === undefined));
check("a new message there is still caught",
    outgoingChannel("POST", "https://discord.com/api/v9/channels/123/messages") === "123");

// --- recommended model marker before/after the provider list loads ---
{
    const source = await readFile(join(plugin, "ui/ModelPicker.tsx"), "utf8");
    const { code } = esbuild.transformSync(source, { loader: "tsx", format: "cjs" });
    const children = (node) => !node || typeof node !== "object"
        ? [] : [node, ...(node.children ?? []).flat(Infinity).flatMap(children)];
    let currentPicker;
    const React = {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children })
    };
    const imports = {
        "@components/Button": { Button: "Button" },
        "@components/Heading": { Heading: "Heading" },
        "@components/Paragraph": { Paragraph: "Paragraph" },
        "@utils/margins": { Margins: { bottom8: "" } },
        "@webpack/common": {
            TextInput: "TextInput", SearchableSelect: "SearchableSelect",
            useState: (...args) => currentPicker.hooks.useState(...args),
            useRef: (...args) => currentPicker.hooks.useRef(...args),
            useEffect: (...args) => currentPicker.hooks.useEffect(...args)
        },
        "../core/locales": { t: key => key },
        "../core/providers": { FREE_MODELS: {} },
        "../core/slots": {
            checkKey: () => currentPicker.checkKey(),
            hasKey: slot => slot.keyed, modelOf: slot => slot.model
        }
    };
    const module = { exports: {} };
    new Function("require", "module", "exports", "React", code)(
        name => imports[name], module, module.exports, React
    );
    function picker() {
        let ticks = 0, lastDeps, loadEffect, cleanup, calls = 0, answer;
        const memo = [];
        const hooks = {
            useState(value) {
                const stateId = ticks++;
                if (!(stateId in memo)) memo[stateId] = value;
                return [memo[stateId], next => memo[stateId] = next];
            },
            useRef(value) {
                const stateId = ticks++;
                if (!(stateId in memo)) memo[stateId] = { current: value };
                return memo[stateId];
            },
            useEffect(effect, deps) {
                if (!lastDeps || deps.some((d, j) => d !== lastDeps[j])) loadEffect = effect;
                lastDeps = deps;
            }
        };
        const frame = {
            hooks,
            checkKey() { calls++; return new Promise(resolve => answer = resolve); }
        };
        const render = (slot, onChoose = () => {}, onVerdict = () => {}) => {
            ticks = 0;
            currentPicker = frame;
            try {
                const result = module.exports.ModelPicker({ slot, revision: slot.revision ?? 1, onChoose, onVerdict });
                if (loadEffect) {
                    cleanup?.();
                    const effect = loadEffect;
                    loadEffect = undefined;
                    cleanup = effect();
                }
                return children(result);
            } finally {
                currentPicker = undefined;
            }
        };
        return { render, unmount: () => cleanup?.(), answer: value => answer(value), calls: () => calls };
    }
    const model = "openai/gpt-oss-120b";
    const primary = { id: "main", provider: "groq", model, keyed: false };
    const marker = nodes => nodes.find(n => n.props["aria-label"] === "model.recommended");
    const main = picker();
    const backup = picker();
    const mainNodes = main.render(primary);
    const backupNodes = backup.render({ ...primary, id: "backup1" });
    check("the default primary model has a star without a key", !!marker(mainNodes));
    check("the default backup model has a star without a key", !!marker(backupNodes));
    const input = backupNodes.find(n => n.type === "TextInput");
    const changes = [];
    backup.render({ ...primary, id: "backup1" }, value => changes.push(value))
        .find(n => n.type === "TextInput").props.onChange("a-custom-model");
    check("the input uses the raw model id and adding a badge does not change edits",
        input?.props.value === model && changes[0] === "a-custom-model");
    check("a missing key never requests provider models", !main.calls() && !backup.calls());
    check("a provider with no preset, a custom model or a blank value stays unstarred",
        !marker(main.render({ ...primary, provider: "openai" }))
        && !marker(main.render({ ...primary, model: "custom" }))
        && !marker(main.render({ ...primary, model: "" })));
    const keyed = picker();
    const fetching = { ...primary, keyed: true };
    const pending = keyed.render(fetching);
    check("the star remains visible while the provider list loads", !!marker(pending));
    const status = nodes => nodes.find(n => n.props.role === "status");
    check("status distinguishes missing key from an in-flight provider request",
        status(mainNodes)?.children[0]?.children[0] === "model.needKey"
        && status(pending)?.children[0]?.children[0] === "model.loading");
    keyed.answer({ verdict: "ok", models: ["another", model] });
    await Promise.resolve();
    const loaded = keyed.render(fetching);
    check("loading message clears after the provider returns models",
        status(loaded)?.children[0]?.children[0] === "model.desc");
    const options = loaded.find(n => n.type === "SearchableSelect")?.props.options ?? [];
    check("a loaded list has one star on its first suggested option, not on the input",
        !marker(loaded) && options[0]?.value === model && options[0]?.label === model + " ★"
        && options.filter(o => o.label.includes("★")).length === 1);

    const primaryLoading = picker();
    const backupLoading = picker();
    const backupProps = { ...fetching, id: "backup1" };
    primaryLoading.render(fetching);
    backupLoading.render(backupProps);
    primaryLoading.answer({ verdict: "ok", models: [model, "main-only"] });
    backupLoading.answer({ verdict: "ok", models: [model, "backup-only"] });
    await Promise.resolve();
    const optionIds = nodes => nodes.find(n => n.type === "SearchableSelect")?.props.options.map(o => o.value) ?? [];
    check("simultaneous provider slots each keep their own model list",
        optionIds(primaryLoading.render(fetching)).includes("main-only")
        && optionIds(backupLoading.render(backupProps)).includes("backup-only"));

    const switching = picker();
    switching.render(fetching);
    const withoutKey = { ...primary, provider: "openai" };
    switching.render(withoutKey);
    switching.answer({ verdict: "ok", models: [model, "must-not-resurface"] });
    await Promise.resolve();
    check("changing to a provider without a key invalidates the old model list",
        !optionIds(switching.render(withoutKey)).includes("must-not-resurface"));

    const mainReverse = picker(), backupReverse = picker();
    mainReverse.render(fetching);
    backupReverse.render(backupProps);
    backupReverse.answer({ verdict: "ok", models: [model, "backup-first"] });
    await Promise.resolve();
    mainReverse.answer({ verdict: "ok", models: [model, "main-second"] });
    await Promise.resolve();
    check("both slots keep their lists when the backup responds first",
        optionIds(mainReverse.render(fetching)).includes("main-second")
        && optionIds(backupReverse.render(backupProps)).includes("backup-first"));

    const removing = picker(), resultAfterRemoval = [];
    removing.render(backupProps, value => resultAfterRemoval.push(value), value => resultAfterRemoval.push(value));
    removing.unmount();
    removing.answer({ verdict: "ok", models: ["unexpected-selection"] });
    await Promise.resolve();
    check("removing a slot ignores late validation and model changes", !resultAfterRemoval.length);

    const clearing = picker(), selectedAfterClear = [];
    clearing.render(fetching, value => selectedAfterClear.push(value));
    clearing.render({ ...fetching, keyed: false, revision: 2 });
    clearing.answer({ verdict: "ok", models: ["unexpected-selection"] });
    await Promise.resolve();
    check("clearing the key in the same slot prevents stale auto-selection", !selectedAfterClear.length);


}

// --- repeated clicks on an incoming message ---
// Run the desktop message handler with a provider response held open, without
// loading Discord or making a real request.
{
    const source = await readFile(join(plugin, "index.tsx"), "utf8");
    const start = source.indexOf("function getMessageContent(");
    const end = source.indexOf("async function explainMessage(", start);
    if (start < 0 || end < 0) throw new Error("Cannot find the desktop translation action");
    const { code } = esbuild.transformSync(source.slice(start, end), { loader: "ts" });
    const loadTranslate = new Function(
        "isJustAName", "UserStore", "collectContext", "translationIdentity", "translate", "showUnderMessage", "notify", "MessageStore",
        code + "\nreturn translateMessage;"
    );
    const requests = [];
    const shown = [];
    const notices = [];
    const translateMessage = loadTranslate(
        () => false, { getCurrentUser: () => ({ id: "reader" }) }, () => "",
        (text, context, mine) => JSON.stringify([text, context, mine]),
        (_kind, text) => new Promise((resolve, reject) => requests.push({ text, resolve, reject })),
        (...args) => shown.push(args), (...args) => notices.push(args), { getMessage: () => undefined }
    );
    const message = { id: "123", channel_id: "456", content: "Bonjour", author: { id: "writer" } };
    const first = translateMessage(message);
    const duplicate = translateMessage(message);
    const other = translateMessage({ ...message, id: "124", content: "Salut" });
    check("two clicks during one translation ask once for that message",
        requests.filter(request => request.text === "Bonjour").length === 1);
    check("a different message can translate at the same time",
        requests.filter(request => request.text === "Salut").length === 1);
    for (const request of requests) request.resolve({ text: "Hello" });
    await Promise.all([first, duplicate, other]);
    check("a repeated click only displays the answer once",
        shown.filter(([id]) => id === message.id).length === 1);

    const failOnce = translateMessage(message);
    requests.at(-1).reject(new Error("network unavailable"));
    await failOnce;
    check("the failure is shown once", notices.length === 1);
    const requestCount = requests.length;
    const retry = translateMessage(message);
    check("a failed request does not block retrying", requests.length === requestCount + 1);
    requests.at(-1).resolve({ text: "Hello again" });
    await retry;

    const textBeforeEdit = { ...message, content: "Bonjour avant la modification" };
    const textAfterEdit = { ...message, content: "Bonjour après la modification" };
    const stale = translateMessage(textBeforeEdit);
    const staleRequest = requests.at(-1);
    const latest = translateMessage(textAfterEdit);
    requests.at(-1).resolve({ text: "After edit" });
    await latest;
    const displayedCount = shown.length;
    staleRequest.resolve({ text: "Before edit" });
    await stale;
    check("a late response cannot overwrite the translation after editing",
        shown.length === displayedCount && shown.at(-1)?.[1].text === "After edit");

    const failingStale = translateMessage(textBeforeEdit);
    const failingStaleRequest = requests.at(-1);
    const replacing = translateMessage(textAfterEdit);
    const failureCount = notices.length;
    failingStaleRequest.reject(new Error("superseded network request"));
    await failingStale;
    check("a superseded error does not emit a failure notification", notices.length === failureCount);
    requests.at(-1).resolve({ text: "The current translation" });
    await replacing;
    check("a superseded request cannot clear the current request",
        shown.at(-1)?.[1].text === "The current translation");

    const beforeRevert = requests.length;
    const original = translateMessage(textBeforeEdit);
    const originalRequest = requests.at(-1);
    const editedAgain = translateMessage(textAfterEdit);
    const editedRequest = requests.at(-1);
    await translateMessage(textBeforeEdit);
    check("a revert reuses the pending translation for the same text",
        requests.length === beforeRevert + 2);
    const beforeResults = shown.length;
    editedRequest.resolve({ text: "Superseded after revert" });
    await editedAgain;
    originalRequest.resolve({ text: "Reverted translation" });
    await original;
    check("only the user’s latest chosen version is displayed after a revert",
        shown.length === beforeResults + 1 && shown.at(-1)?.[1].text === "Reverted translation");
}

// --- the settings footer: the updater is conditional, logs never are ---
{
    const source = await readFile(join(plugin, "ui/UpdatePanel.tsx"), "utf8");
    const { code } = esbuild.transformSync(source, { loader: "tsx", format: "cjs" });
    const children = node => !node || typeof node !== "object"
        ? [] : [node, ...(node.children ?? []).flat(Infinity).flatMap(children)];
    function renderFooter({ desktop, published, selectedChannel = "testing", localized = false, switched = [] }) {
        const React = {
            createElement: (type, props, ...children) => ({ type, props: props ?? {}, children })
        };
        const module = { exports: {} };
        const imports = {
            "@components/Button": { Button: "Button" },
            "@components/Paragraph": { Paragraph: "Paragraph" },
            "@utils/css": { classNameFactory: prefix => key => prefix + key },
            "@utils/native": { relaunch: () => {} },
            "@webpack/common": { useState: initial => [initial, () => {}] },
            "../core/bridge": { onDesktop: () => desktop, isPublishedUserscript: () => published },
            "../core/locales": { t: localized ? t : key => key },
            "../updater": { channel: () => selectedChannel, setChannel: next => switched.push(next) }
        };
        new Function("require", "module", "exports", "React", code)(
            name => imports[name], module, module.exports, React
        );
        const logsAction = React.createElement("LogButton", {});
        const version = React.createElement("BuildVersion", {});
        return children(module.exports.UpdatePanel({ logsAction, version }));
    }
    const actionOrder = nodes => {
        const row = nodes.find(n => n.props.className === "vc-aitrans-foot-actions");
        return children(row).filter(n => n.type === "Button" || n.type === "LogButton")
            .map(n => n.type).join(",");
    };
    for (const [name, desktop, published] of [
        ["desktop", true, false], ["published browser build", false, true], ["local browser", false, false]
    ]) {
        const nodes = renderFooter({ desktop, published });
        const canUpdate = desktop || published;
        check(name + " footer places logs next to updates when available",
            actionOrder(nodes) === (canUpdate ? "Button,LogButton" : "LogButton"));
        check(name + " footer announces updater changes only where updating is supported",
            nodes.some(n => n.props.role === "status") === canUpdate);
        check(name + " footer always shows the current build",
            nodes.some(n => n.type === "BuildVersion"));
        check(name + " footer shows the channel switch only when updating is supported",
            nodes.some(n => n.type === "button") === canUpdate);
    }

    // Both channels are publicly distributed. The user-facing names must
    // distinguish stable from testing without changing the saved "release" ID.
    // These local terms are intentionally specific enough to catch the former
    // "released/published" wording in every language.
    const stableTerm = {
        en: /\bstable\b/, ru: /стабильн/, uk: /стабільн/, ro: /\bstabil[e]?\b/,
        de: /\bstabil\w*\b/, es: /\bestables?\b/, fr: /\bstables?\b/, pt: /\bestável\b|\bestáveis\b/,
        ja: /安定版/, zh: /稳定版/, th: /เสถียร/, vi: /ổn định/,
        tr: /[Kk]ararlı/, id: /\bstabil\b/, ar: /المستقر/, ko: /안정/
    };
    const testingTerm = {
        en: /testing/, ru: /тестов/, uk: /тестов/, ro: /test/,
        de: /Test/, es: /prueba/, fr: /test/, pt: /teste/,
        ja: /テスト版/, zh: /测试版/, th: /ทดสอบ/, vi: /thử nghiệm/,
        tr: /[Tt]est/, id: /uji coba/, ar: /التجريبي/, ko: /테스트/
    };
    // An install can fail the same way every time, and "Try again" alone leads nowhere then.
    const installCommand = {
        en: /install command/, ru: /команду установки/, uk: /команду встановлення/, ro: /comanda de instalare/,
        de: /Installationsbefehl/, es: /comando de instalación/, fr: /commande d'installation/, pt: /comando de instalação/,
        ja: /インストール用のコマンド/, zh: /安装命令/, th: /คำสั่งติดตั้ง/, vi: /lệnh cài đặt/,
        tr: /kurulum komutunu/, id: /perintah instalasi/, ar: /أمر التثبيت/, ko: /설치 명령/
    };
    for (const language of LANGUAGES) {
        locale = language;
        const toStable = [], toTesting = [];
        const testing = renderFooter({desktop: true, published: false, selectedChannel: "testing", localized: true, switched: toStable});
        const stable = renderFooter({desktop: true, published: false, selectedChannel: "release", localized: true, switched: toTesting});
        const stableButton = testing.find(n => n.type === "button");
        const testingButton = stable.find(n => n.type === "button");
        const stableText = stableButton.children.join("");
        const testingText = testingButton.children.join("");
        check(language + ": stable and testing footer text is localized and unambiguous",
            stableText === t("update.toRelease") && testingText === t("update.toTesting")
            && stableTerm[language].test(stableText) && stableTerm[language].test(t("update.fromRelease"))
            && testingTerm[language].test(testingText) && testingTerm[language].test(t("update.fromTesting"))
            && !stableTerm[language].test(testingText) && !testingTerm[language].test(stableText),
            { stableText, testingText, fromStable: t("update.fromRelease"), fromTesting: t("update.fromTesting") });
        stableButton.props.onClick();
        testingButton.props.onClick();
        check(language + ": localized buttons still switch exact internal channel IDs",
            toStable.join("") === "release" && toTesting.join("") === "testing");
        check(language + ": updater error and development wording do not blame GitHub",
            !/github/i.test(t("update.offline")) && !/github/i.test(t("update.dev")));
        check(language + ": a failed install still names the install command as the way out",
            installCommand[language].test(t("update.failed")), t("update.failed"));
    }
    const dashed = LANGUAGES.filter(language => {
        locale = language;
        return ["mode.desc", "update.failed", "update.offline", "update.dev", "update.fromRelease", "update.fromTesting"]
            .some(key => t(key).includes("—"));
    });
    check("the lines on auto-translation and updates carry no em dash", dashed.length === 0, dashed);
    locale = "uk";
    check("Ukrainian Show Original names the original, not outgoing text",
        t("showOriginal.name") === "Показувати оригінал під надісланими повідомленнями", t("showOriginal.name"));
    locale = "ru";
    check("Russian stable-channel button uses the requested wording",
        t("update.toRelease") === "Вернуться к стабильным сборкам", t("update.toRelease"));
    locale = "en";
}

// --- the headings, in a page shaped like Vencord's plugin window ---

class Text {
    constructor(value) {
        this.nodeType = 3;
        this.nodeValue = value;
    }
}

/** Only what ModalHeadings asks of the page: closest, one selector, attributes, children. */
class Element {
    constructor(tag, classes = [], children = []) {
        this.nodeType = 1;
        this.tag = tag;
        this.classes = classes;
        this.attributes = {};
        this.childNodes = children.map(c => typeof c === "string" ? new Text(c) : c);
        for (const child of this.childNodes) child.parent = this;
    }

    getAttribute(name) {
        return this.attributes[name] ?? null;
    }

    setAttribute(name, value) {
        this.attributes[name] = String(value);
    }

    closest(selector) {
        if (!selector.startsWith(".")) throw new Error(`unsupported selector ${selector}`);
        for (let at = this; at; at = at.parent) if (at.classes.includes(selector.slice(1))) return at;
        return null;
    }

    querySelectorAll(selector) {
        if (selector !== ":scope > section > h3") throw new Error(`unsupported selector ${selector}`);
        return this.childNodes
            .filter(c => c.tag === "section")
            .flatMap(section => section.childNodes.filter(c => c.tag === "h3"));
    }
}

function pluginWindow() {
    const authors = new Element("h3", [], ["Authors"]);
    const settings = new Element("h3", [], ["Settings"]);
    const row = new Element("div");
    const deeper = new Element("h3", [], ["Settings"]);

    const content = new Element("div", ["vc-settings-modal-content"], [
        new Element("section", [], [authors, new Element("div")]),
        new Element("div", [], [new Element("section", [], [row])]),
        new Element("section", [], [settings, new Element("div", [], [deeper])])
    ]);

    return { content, authors, settings, row, deeper };
}

{
    const page = pluginWindow();
    locale = "ru";
    localizeHeadings(page.row);
    check("Authors becomes Авторы", page.authors.childNodes[0].nodeValue === "Авторы", page.authors.childNodes[0].nodeValue);
    check("Settings becomes Настройки", page.settings.childNodes[0].nodeValue === "Настройки");
    check("a heading further down is not touched", page.deeper.childNodes[0].nodeValue === "Settings");

    locale = "ja";
    localizeHeadings(page.row);
    check("the language can change while the window is open",
        page.authors.childNodes[0].nodeValue === "作者" && page.settings.childNodes[0].nodeValue === "設定");

    locale = "en";
    localizeHeadings(page.row);
    check("and go back to English",
        page.authors.childNodes[0].nodeValue === "Authors" && page.settings.childNodes[0].nodeValue === "Settings");
}

{
    // Not inside a plugin window at all, or with nothing to start from: nothing happens.
    const stray = new Element("div", [], [new Element("section", [], [new Element("h3", [], ["Settings"])])]);
    locale = "ru";
    localizeHeadings(stray);
    localizeHeadings(null);
    check("outside the plugin's window nothing is touched", stray.childNodes[0].childNodes[0].childNodes[0].nodeValue === "Settings");

    // A heading that holds more than the word, or another word, is Vencord's business.
    const page = pluginWindow();
    page.authors.childNodes.push(new Element("span", [], ["!"]));
    page.settings.childNodes[0].nodeValue = "Preferences";
    localizeHeadings(page.row);
    check("a heading with anything else in it is left alone", page.authors.childNodes[0].nodeValue === "Authors");
    check("so is one that says something else", page.settings.childNodes[0].nodeValue === "Preferences");
    locale = "en";
}

// --- updating a copy that lives in a browser tab ---
//
// The userscript is updated by its userscript manager. What the plugin can do
// is say whether that has happened and hand the manager the file, and none of
// it must reach anything but the build site.

const OWN = "abc1234-def5678";

/** The core as the build robot leaves it: the same two lines, rewritten the way build/github.sh does. */
async function bridgeAs(channel) {
    const outfile = join(out, `bridge-${channel ?? "unpublished"}.mjs`);

    await esbuild.build({
        stdin: {
            contents: `export { Bridge, isPublishedUserscript, onDesktop } from "./core/bridge";\n`,
            resolveDir: plugin,
            loader: "ts"
        },
        bundle: true,
        format: "esm",
        platform: "node",
        outfile,
        logLevel: "error",
        plugins: [{
            name: "robot",
            setup(build) {
                build.onLoad({ filter: /core[\\/]bridge\.ts$/ }, async args => {
                    let text = await readFile(args.path, "utf8");

                    if (channel) {
                        const named = text.replace(/^const BROWSER_BUILD = "web";$/m, `const BROWSER_BUILD = "${OWN}";`);
                        const stamped = named.replace(/^const BROWSER_CHANNEL: string = "dev";$/m,
                            `const BROWSER_CHANNEL: string = "${channel}";`);

                        check(`the robot's two lines are still in bridge.ts (${channel})`,
                            named !== text && stamped !== named);
                        text = stamped;
                    }

                    return { contents: text, loader: "ts" };
                });
            }
        }]
    });

    return import(outfile);
}

const asked = [];
const sent = [];
const opened = [];
const assigned = [];
let served = { status: 200, body: JSON.stringify({ build: OWN, channel: "release" }) };
let blocked = false;

globalThis.GM_xmlhttpRequest = options => {
    asked.push(options.url);
    sent.push(options.data);
    setImmediate(() => served === "silence" ? options.onerror() : options.onload({
        status: served.status,
        responseText: served.body,
        responseHeaders: ""
    }));
    return { abort() { } };
};

globalThis.window = {
    open: url => (opened.push(url), blocked ? null : {}),
    location: { assign: url => assigned.push(url) }
};

const serve = build => served = { status: 200, body: JSON.stringify({ build }) };
const reset = () => { asked.length = opened.length = assigned.length = 0; blocked = false; };

globalThis.IS_USERSCRIPT = true;

const release = await bridgeAs("release");
const testing = await bridgeAs("testing");

check("a published userscript is one", release.isPublishedUserscript() === true && testing.isPublishedUserscript() === true);
check("and is not a desktop copy", release.onDesktop() === false);

reset();
serve(OWN);
check("the newest build is the one running: current",
    (await release.Bridge.checkAiTranslateUpdate("release")).state === "current");
check("it asked the released channel, and only that",
    asked.length === 1 && asked[0] === "https://builds.zolatau.com/build.json", asked.join());

reset();
serve("0000000-1111111");
check("another build is out: available", (await release.Bridge.checkAiTranslateUpdate("release")).state === "available");

reset();
serve(OWN);
check("the other channel is another script even with the same build: available",
    (await release.Bridge.checkAiTranslateUpdate("testing")).state === "available");
check("the testing channel is asked at its own address", asked[0] === "https://builds.zolatau.com/testing/build.json", asked.join());

reset();
serve(OWN);
check("a testing userscript following testing: current",
    (await testing.Bridge.checkAiTranslateUpdate("testing")).state === "current");
check("a setting this version does not know is the released channel",
    (await release.Bridge.checkAiTranslateUpdate("nightly")).state === "current" && asked.at(-1) === "https://builds.zolatau.com/build.json");

reset();
served = { status: 500, body: "oops" };
check("the build site failing is offline, not an update", (await release.Bridge.checkAiTranslateUpdate("release")).state === "offline");

served = { status: 200, body: "{\"nothing\":1}" };
check("an answer that names no build is offline", (await release.Bridge.checkAiTranslateUpdate("release")).state === "offline");

served = { status: 200, body: "not json" };
check("an answer that is not JSON is offline", (await release.Bridge.checkAiTranslateUpdate("release")).state === "offline");

served = "silence";
check("no answer at all is offline", (await release.Bridge.checkAiTranslateUpdate("release")).state === "offline");

reset();
check("handing the release script over opens its own address",
    (await release.Bridge.installAiTranslateUpdate("release")).ok === true
    && opened.length === 1 && opened[0] === "https://builds.zolatau.com/ai-translate.user.js", opened.join());
check("and asks nothing else", asked.length === 0);

reset();
await release.Bridge.installAiTranslateUpdate("testing");
check("switching to testing hands over the testing script",
    opened[0] === "https://builds.zolatau.com/testing/ai-translate.user.js", opened.join());

reset();
blocked = true;
await release.Bridge.installAiTranslateUpdate("release");
check("a blocked pop-up sends the page itself there",
    assigned.length === 1 && assigned[0] === "https://builds.zolatau.com/ai-translate.user.js", assigned.join());

// A copy nothing published has nothing to be updated from.
const unpublished = await bridgeAs(null);
reset();
serve("0000000-1111111");
check("a copy somebody built is not a published userscript", unpublished.isPublishedUserscript() === false);
check("it says it is a development copy, without asking anyone",
    (await unpublished.Bridge.checkAiTranslateUpdate("release")).state === "dev" && asked.length === 0);
check("and hands nothing over",
    (await unpublished.Bridge.installAiTranslateUpdate("release")).ok === false && opened.length === 0);

// Nor does a browser copy that is not a userscript: an extension is kept by its store.
globalThis.IS_USERSCRIPT = false;
const extension = await bridgeAs("release");
reset();
check("an extension copy is not asked about either",
    (await extension.Bridge.checkAiTranslateUpdate("release")).state === "dev" && asked.length === 0);

// --- the build a support report names ---
//
// Whoever reads a report has to read its build line the same way whichever copy
// sent it: the plugin's version, then the build in brackets. A desktop copy's
// is written by native.ts, a browser copy's by bridge.ts.

const VERSION = (await readFile(join(plugin, "core/version.ts"), "utf8")).match(/^export const VERSION = "(.+)";$/m)?.[1];
check("the plugin's version can be read from core/version.ts", /^\d+\.\d+\.\d+[a-z]?$/.test(VERSION), VERSION);

const report = JSON.stringify({ endpoint: "https://relay.example/report", body: { subject: "s", message: "m" } });

async function reportOf(bridge) {
    await bridge.Bridge.sendAiTranslateFeedback(report);
    return JSON.parse(sent.at(-1));
}

globalThis.IS_USERSCRIPT = true;
globalThis.IS_EXTENSION = false;
const fromRelease = await reportOf(release);
check("a userscript's report: the version, then its build in brackets, as a userscript",
    fromRelease.build === `${VERSION} (userscript ${OWN})`, fromRelease.build);
check("and the rest of the report goes as the form wrote it", fromRelease.subject === "s" && fromRelease.message === "m");

const fromTesting = (await reportOf(testing)).build;
check("a testing userscript says so inside the brackets", fromTesting === `${VERSION} (userscript ${OWN} testing)`, fromTesting);

const fromSource = (await reportOf(unpublished)).build;
check("a userscript somebody built has no build of the robot's to name",
    fromSource === `${VERSION} (userscript web)`, fromSource);

globalThis.IS_USERSCRIPT = false;
globalThis.IS_EXTENSION = true;
const fromExtension = (await reportOf(extension)).build;
check("an extension says so in front of its build", fromExtension === `${VERSION} (extension ${OWN})`, fromExtension);

globalThis.IS_EXTENSION = false;
const fromPlain = (await reportOf(release)).build;
check("a browser copy that is neither is only its build", fromPlain === `${VERSION} (${OWN})`, fromPlain);

// The desktop copy: native.ts as Electron's main process runs it, which finds the build the installer wrote beside it.
const desktop = join(out, "desktop");
await mkdir(join(desktop, "node_modules", "electron"), { recursive: true });
// Electron's session hands its requests to the fetch below; test/native.mjs checks the route itself.
await writeFile(join(desktop, "node_modules", "electron", "index.js"),
    "module.exports = { session: { fromPartition: () => ({ fetch: (url, init) => globalThis.fetch(url, init) }) } };\n");
await esbuild.build({
    entryPoints: [join(plugin, "native.ts")],
    bundle: true,
    format: "cjs",
    platform: "node",
    outfile: join(desktop, "native.cjs"),
    external: ["electron"],
    logLevel: "error"
});
const native = createRequire(import.meta.url)(join(desktop, "native.cjs"));

const posted = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => (posted.push(init.body), new Response("", { status: 200 }));

async function desktopBuild(installed) {
    const file = join(desktop, "build.json");
    if (installed) await writeFile(file, JSON.stringify(installed));
    else await rm(file, { force: true });

    await native.sendAiTranslateFeedback({}, report);
    return JSON.parse(posted.at(-1)).build;
}

const desktopRelease = await desktopBuild({ build: OWN, channel: "release" });
check("a desktop copy's report: the version, then its build in brackets", desktopRelease === `${VERSION} (${OWN})`, desktopRelease);

const desktopTesting = await desktopBuild({ build: OWN, channel: "testing" });
check("a testing build says so inside the brackets", desktopTesting === `${VERSION} (${OWN} testing)`, desktopTesting);

const desktopOlder = await desktopBuild({ build: OWN });
check("a copy installed before there were two channels is a release", desktopOlder === `${VERSION} (${OWN})`, desktopOlder);

const desktopSource = await desktopBuild(null);
check("a copy built from source has no build to name: dev", desktopSource === `${VERSION} (dev)`, desktopSource);

// --- which build a copy is, for the line under the Logs button ---

const DISK = "fedcba9-7654321";
await writeFile(join(desktop, "build.json"), JSON.stringify({ build: DISK, channel: "release" }));
globalThis.VencordNative = { pluginHelpers: { "AI Translate": { makeAiTranslateRequest: async () => "", whichBuild: () => native.whichBuild({}) } } };
const fromMain = await testing.Bridge.whichBuild();
check("a desktop renderer asks its main process, which reads the disk",
    fromMain.build === DISK && fromMain.channel === "release", JSON.stringify(fromMain));

// An update installed without a restart runs the new renderer against the main
// process Discord started with, which before 0.2.4a had no whichBuild.
globalThis.VencordNative = { pluginHelpers: { "AI Translate": { makeAiTranslateRequest: async () => "" } } };
const fromStamp = await testing.Bridge.whichBuild();
check("a main process from before the rename: the build stamped into the renderer answers",
    testing.onDesktop() && fromStamp.build === OWN && fromStamp.channel === "testing", JSON.stringify(fromStamp));
delete globalThis.VencordNative;

globalThis.fetch = realFetch;

await import("./settings-navigation.mjs");

await rm(out, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
