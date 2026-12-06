/*
 * AI Translate — does a rule actually work?
 *
 * test/prompts.mjs pins the wording a rule is sent with. Nothing said whether
 * the rule then does its job, so every defect was fixed by hand and could come
 * back on the next model without a check going red. This runs the real core
 * against a real provider on test/corpus/cases.json, several times each
 * because models are not deterministic, and prints how many runs each case
 * survived.
 *
 * It costs tokens, so it is never part of the robot. Run it by hand:
 *
 *   node test/quality.mjs                  every case, both providers, 3 runs
 *   node test/quality.mjs --provider=groq --runs=5
 *   node test/quality.mjs --case=a-pronoun-keeps-its-part   or several, joined by commas
 *   node test/quality.mjs --group=reverse   one batch of cases
 *   node test/quality.mjs --dry             say what would be asked, ask nothing
 *   node test/quality.mjs --pace=30        seconds between requests
 *   node test/quality.mjs --waits=0        do not wait out a refusal
 *
 * A case says what the answer must and must not contain, and in "anyOf" lists
 * of which one is enough: "I" in Japanese is any of several words. A correction can
 * also be "unchanged": judged the way the plugin judges it, by its words
 * alone, because a comma or a capital it added is never shown to anybody.
 *
 * "must", "mustNot" and "anyOf" ignore case, which is right for words and
 * wrong for capitals. Where case is the lesson, "mustExact", "mustNotExact" and
 * "anyOfExact" take the same shapes and compare the answer as it is: a message
 * typed in lower case stays in lower case, "TOLD YOU" stays shouted.
 * "lowercase": true says the answer holds no capital at all: any letter that
 * has case and is upper case fails the run and is named. A script with no case
 * (Japanese, Arabic) never counts, and for a correction only the corrected
 * message is read, not the "why:" line under it. "allowCapitals" lists whole
 * words that may keep theirs, those the plugin or the language puts there:
 * ["I", "Anna"]. A word is a run of letters, so "I" also covers "I'm" and
 * "I'll"; a capital inside a longer word ("McDonald") needs the word itself.
 * "author" names who wrote the message, and "direct" makes its chat one
 * between the reader and that one person.
 *
 * Keys come from the environment and never from the repository:
 *   GROQ_API_KEY, or GROQ_API_KEY_ADDITIONAL, GROQ_API_ADDITIONAL or GROQ_API_KEY_2
 *   GEMINI_API_KEY
 */

import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = resolve(HERE, "..");

const arg = (name, fallback) => {
    const found = process.argv.find(a => a.startsWith(`--${name}=`));
    return found ? found.slice(name.length + 3) : fallback;
};

const RUNS = Number(arg("runs", 3));
const ONLY = arg("case", "");
const GROUP = arg("group", "");
/** Prints what each case would ask and sends nothing, so a typo costs no tokens. */
const DRY = process.argv.includes("--dry");
const WANTED = arg("provider", "both");
/** How many times one run may be told to wait before it counts as failed. */
const WAITS = Number(arg("waits", 3));

/** What each provider is asked, and with how long a pause between requests. */
const PROVIDERS = {
    groq: {
        key: () => process.env.GROQ_API_KEY || process.env.GROQ_API_KEY_ADDITIONAL
            || process.env.GROQ_API_ADDITIONAL || process.env.GROQ_API_KEY_2,
        model: arg("model", "openai/gpt-oss-120b"),
        // 8000 tokens a minute on the free tier against ~3500 a request.
        pace: Number(arg("pace", 26))
    },
    gemini: {
        key: () => process.env.GEMINI_API_KEY,
        model: arg("model", "gemini-3.8-flash"),
        pace: Number(arg("pace", 5))
    }
};

const WHERE = [process.env.ESBUILD, "esbuild", `${process.env.TOOLS}/esbuild`, `${process.env.HOME}/tools/node_modules/esbuild`]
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

const out = await mkdtemp(join(tmpdir(), "ai-translate-quality-"));
await esbuild.build({
    stdin: {
        contents: `export { useHost } from "./core/host";\n`
            + `export { translate, collectContext, forgetAnswers } from "./core/translate";\n`
            + `export { asText, clear } from "./core/log";\n`
            + `export { sameMessage, splitCorrection } from "./core/learn";\n`,
        resolveDir: PLUGIN,
        loader: "ts"
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: join(out, "core.mjs"),
    logLevel: "error"
});

// No GM_xmlhttpRequest here, so core/net.ts reaches for fetch and the requests
// are real. That is the whole point of this file.
const { useHost, translate, collectContext, forgetAnswers, asText, clear, sameMessage, splitCorrection }
    = await import(join(out, "core.mjs"));

const cases = JSON.parse(await readFile(join(HERE, "corpus", "cases.json"), "utf-8"));
const chosen = cases
    .filter(c => !ONLY || ONLY.split(",").includes(c.id))
    .filter(c => !GROUP || c.group === GROUP);
if (!chosen.length) {
    console.error(ONLY ? `No case called ${ONLY}.` : "The corpus is empty.");
    process.exit(2);
}

let settings = {};
let history = [];
/** Whether the case's chat is between the reader and one other person. */
let direct = false;
const notices = [];
useHost({
    config: () => settings,
    set: () => { },
    recent: () => history,
    meId: () => "me",
    notice: text => notices.push(text),
    isDirect: () => direct
});

/** A case's own conversation, in the shape core/host.ts hands over. */
const conversation = kase => (kase.context ?? []).map((line, i) => ({
    id: String(i + 1),
    authorId: line.who === "me" ? "me" : `them-${line.name}`,
    authorName: line.name,
    content: line.text
}));

const sleep = ms => new Promise(done => setTimeout(done, ms));

/** How long a refusal asked for, read back out of the message a person sees. */
function waitAsked(message) {
    const seconds = message.match(/Try again in (\d+) s\b/)?.[1];
    if (seconds) return Number(seconds) * 1000;

    const minutes = message.match(/Try again in (\d+) min\b/)?.[1];
    if (minutes) return Number(minutes) * 60_000;

    // A day's worth of waiting is not waiting, it is tomorrow.
    return 0;
}

/** The settings one case is run under, with everything else left at its default. */
function settingsFor(kase, provider) {
    const { model } = PROVIDERS[provider];

    return {
        provider,
        [`${provider}ApiKey`]: PROVIDERS[provider].key(),
        [`${provider}Model`]: model,
        baseUrl: "",
        sentLanguage: kase.kind === "sent" || kase.kind === "correct" ? kase.to : "English",
        receivedLanguage: kase.kind === "sent" ? "Russian" : kase.to,
        thinkingLevel: "low",
        mode: "always",
        enabledChannels: "",
        onError: "hold",
        gender: "unset",
        formality: "match",
        glossary: "",
        extraInstructions: "",
        useContext: !!kase.context,
        locale: "en",
        fallbackProvider: "none",
        ...(kase.settings ?? {})
    };
}

/** The first word of the text that carries a capital and is not allowed to, or undefined. */
function firstCapital(text, allowed = []) {
    return (text.match(/\p{L}+/gu) ?? []).find(word => /[\p{Lu}\p{Lt}]/u.test(word) && !allowed.includes(word));
}

/** What went wrong with one answer, or nothing when it is right. */
function faults(kase, text) {
    const said = text.toLowerCase();
    const missing = (kase.must ?? []).filter(p => !said.includes(p.toLowerCase()));
    const present = (kase.mustNot ?? []).filter(p => said.includes(p.toLowerCase()));
    const noneOf = (kase.anyOf ?? []).filter(list => !list.some(p => said.includes(p.toLowerCase())));

    // The same, with case counted.
    const missingExactly = (kase.mustExact ?? []).filter(p => !text.includes(p));
    const presentExactly = (kase.mustNotExact ?? []).filter(p => text.includes(p));
    const noneOfExactly = (kase.anyOfExact ?? []).filter(list => !list.some(p => text.includes(p)));

    // The plugin shows a correction only when a word changed, so that, and not
    // a comma it added and then dropped unseen, is what fails the case.
    const shown = kase.unchanged && !sameMessage(kase.text, splitCorrection(text).native);

    // A correction is a message and a "why:" line in the reader's language;
    // only the message is typed by the writer.
    const typed = kase.kind === "correct" ? splitCorrection(text).native : text;
    const capital = kase.lowercase ? firstCapital(typed, kase.allowCapitals) : undefined;

    return [
        ...missing.map(p => `missing ${JSON.stringify(p)}`),
        ...present.map(p => `says ${JSON.stringify(p)}`),
        ...noneOf.map(list => `missing any of ${list.map(p => JSON.stringify(p)).join(" / ")}`),
        ...missingExactly.map(p => `missing exactly ${JSON.stringify(p)}`),
        ...presentExactly.map(p => `says exactly ${JSON.stringify(p)}`),
        ...noneOfExactly.map(list => `missing exactly any of ${list.map(p => JSON.stringify(p)).join(" / ")}`),
        ...(capital ? [`has a capital: ${JSON.stringify(capital)}`] : []),
        ...(shown ? ["a correction would be shown"] : [])
    ];
}

const results = [];

if (DRY) {
    for (const kase of chosen) {
        history = conversation(kase);
        console.log(`\n${kase.skip ? "SKIP" : kase.kind.padEnd(8)} ${kase.id}  → ${kase.to}`);
        if (kase.skip) {
            console.log(`  ! ${kase.skip}`);
            continue;
        }
        for (const line of kase.context ?? []) console.log(`  context  ${line.name}: ${line.text}`);
        console.log(`  message  ${kase.text}`);
        if (kase.must?.length) console.log(`  must     ${kase.must.join(" · ")}`);
        if (kase.mustNot?.length) console.log(`  must not ${kase.mustNot.join(" · ")}`);
        for (const list of kase.anyOf ?? []) console.log(`  one of   ${list.join(" / ")}`);
        if (kase.mustExact?.length) console.log(`  must, as typed      ${kase.mustExact.join(" · ")}`);
        if (kase.mustNotExact?.length) console.log(`  must not, as typed  ${kase.mustNotExact.join(" · ")}`);
        for (const list of kase.anyOfExact ?? []) console.log(`  one of, as typed    ${list.join(" / ")}`);
        if (kase.lowercase) console.log(`  lower case throughout${kase.allowCapitals?.length ? `, but may keep: ${kase.allowCapitals.join(" · ")}` : ""}`);
        if (kase.unchanged) console.log("  unchanged, by its words");
    }
    console.log(`\n${chosen.filter(c => !c.skip).length} case(s) would be asked, nothing was.`);
    process.exit(0);
}

for (const provider of Object.keys(PROVIDERS)) {
    if (WANTED !== "both" && WANTED !== provider) continue;
    if (!PROVIDERS[provider].key()) {
        console.log(`\n${provider}: no key in the environment, skipped`);
        continue;
    }

    console.log(`\n=== ${provider}, ${PROVIDERS[provider].model}, ${RUNS} run(s) a case ===\n`);

    for (const kase of chosen) {
        history = conversation(kase);
        direct = !!kase.direct;

        // A case the corpus holds but cannot yet judge. Named rather than left
        // out, so it is plain what is not covered.
        if (kase.skip) {
            console.log(`SKIP      ${kase.id}`);
            console.log(`       ! ${kase.skip}`);
            continue;
        }

        settings = settingsFor(kase, provider);

        let passed = 0;
        let refused = 0;
        const said = [];
        const why = new Set();

        for (let run = 0; run < RUNS; run++) {
            if (run || results.length) await sleep(PROVIDERS[provider].pace * 1000);

            let answer;
            // A free tier says how long to wait, so wait that rather than
            // counting its refusal as the plugin getting the answer wrong.
            for (let left = WAITS; ; left--) {
                // The plugin keeps what it was told for a message it has seen,
                // which is right in chat and wrong here: a run answered from
                // that is the first run again, not a new one.
                forgetAnswers();
                clear();
                try {
                    // The context the plugin would choose for this kind and this message, and who wrote
                    // it, as Discord says it, where a case names them.
                    const context = kase.context || kase.author !== undefined
                        ? collectContext("c", undefined, kase.author, { kind: kase.kind, text: kase.text }) : "";
                    answer = (await translate(kase.kind, kase.text, context)).text;
                    break;
                } catch (e) {
                    const asked = waitAsked(e.message);
                    if (asked && left > 0) {
                        console.log(`       … told to wait ${Math.round(asked / 1000)}s, waiting`);
                        await sleep(asked + 2000);
                        continue;
                    }

                    // The message a person would see says little about why; the
                    // log line underneath it carries the status and the answer.
                    const last = asText().split("\n").filter(Boolean).slice(-2).join(" / ");
                    why.add(`threw: ${e.message}`);
                    if (last) why.add(`log: ${last.slice(0, 300)}`);
                    break;
                }
            }

            if (answer === undefined) {
                refused++;
                said.push("(no answer)");
                continue;
            }

            const wrong = faults(kase, answer);
            if (!wrong.length) passed++;
            else wrong.forEach(w => why.add(w));
            said.push(answer.replace(/\n/g, " ⏎ "));
        }

        // A provider that never answered has not got the translation wrong, and
        // saying so in the same breath as a real failure hides both.
        const answered = RUNS - refused;
        const mark = refused === RUNS ? "NONE" : passed === answered ? "PASS" : passed ? "PART" : "FAIL";
        const tail = refused ? `, ${refused} unanswered` : "";
        console.log(`${mark} ${passed}/${answered || RUNS}${tail}  ${kase.id}`);
        for (const line of said) console.log(`       → ${line}`);
        for (const line of why) console.log(`       ! ${line}`);

        results.push({ provider, id: kase.id, passed, of: RUNS, refused });
    }
}

await rm(out, { recursive: true, force: true });

console.log("\n=== how each case did ===\n");

const judged = results.filter(r => r.refused < r.of);
const whole = judged.filter(r => r.passed === r.of - r.refused).length;

for (const r of results) {
    const answered = r.of - r.refused;
    console.log(answered
        ? `  ${r.passed}/${answered}  ${r.provider}  ${r.id}${r.refused ? `  (${r.refused} unanswered)` : ""}`
        : `  never answered  ${r.provider}  ${r.id}`);
}

const silent = results.length - judged.length;
console.log(`\n${whole} of ${judged.length} judged cases came through every answer they got.`);
if (silent) console.log(`${silent} could not be judged: the provider never answered.`);

// A provider that would not answer is not the plugin being wrong.
process.exit(whole === judged.length ? 0 : 1);
