/*
 * AI Translate — AI Learn, the part that needs no Discord.
 *
 * Deciding whether a message is the writer's own attempt at the language they
 * are learning, working out what a correction actually changed, and keeping
 * the corrections that have been made. The first two are done here rather than
 * asked of a model: one costs nothing and the other has one right answer.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { config, set } from "./host";
import { hasCase, languageNamed, ukrainianProseEvidence } from "./languages";
import { keepPieces } from "./keep";

/** Below this many words a correction is pedantry: "ok", "thanks", "lol". */
const ENOUGH_WORDS = 4;

/** What a word is, for counting and for comparing: letters and digits. */
const WORDS = /[\p{L}\p{N}][\p{L}\p{N}'\u2019\u2010\u2011-]*/gu;

export const wordsOf = (text: string) => text.match(WORDS) ?? [];

/**
 * The words as they are compared. "i\u2019ll" is "i'll", Ukrainian "м\u02bcята" is
 * "м'ята", and U+2011 is the keyboard's hyphen: a model's typography is never a
 * correction of the person's. Split first and lowered after: Turkish "İ" lowers
 * to two characters, "i" and a dot, and lowered first it split "İstanbul" in
 * two, so every mark after it moved one word along.
 */
const compared = (text: string) => wordsOf(text)
    .map(word => word.toLowerCase().replace(/i\u0307/g, "i")
        .replace(/[\u2019\u02bc]/g, "'").replace(/[\u2010\u2011]/g, "-"));

/**
 * Whether this looks like the writer having a go at the target language
 * themselves, rather than a message to translate.
 *
 * `share` is how much of the text is written in the target language's own
 * script, which the core works out already. Script alone decides it for the
 * pairs that differ in alphabet. For Ukrainian, use conservative
 * language-specific evidence and route ambiguous Cyrillic to translation.
 * Other targets retain the existing script-based shortcut.
 */
export function looksLikeOwnAttempt(typed: string, share: number) {
    if (!(share >= 0.97 && wordsOf(typed).length >= ENOUGH_WORDS)) return false;
    if (languageNamed(String(config().sentLanguage))?.code === "uk") {
        const kept = keepPieces(typed, true);
        const prose = kept.bare(kept.masked);
        // A leading address (including a lower-case nickname) is not prose.
        // Unlike translated output, the as-typed shortcut must not exempt a
        // copied capitalized Russian word: it has not been translated yet.
        const evidence = ukrainianProseEvidence(prose);
        // With two Cyrillic languages, uncertainty must go to translation,
        // not to a nonblocking correction that sends the message as typed.
        return evidence.ukrainian > 0 && !evidence.russian;
    }
    return true;
}

/**
 * The model answers with the corrected message, and one last line saying what
 * was wrong when it changed anything. The marker is needed because a message
 * can run to several lines of its own, so position alone cannot tell them
 * apart; it is only ever read off the last line.
 */
const WHY = /^\s*why\s*:\s*/i;

export function splitCorrection(answer: string) {
    const lines = answer.split("\n");
    const last = lines[lines.length - 1] ?? "";

    if (lines.length > 1 && WHY.test(last))
        return { native: lines.slice(0, -1).join("\n").trimEnd(), why: last.replace(WHY, "").trim() };

    return { native: answer, why: "" };
}

/** A correction worth keeping: what was written, what it should have been. */
export interface Correction {
    typed: string;
    native: string;
    why: string;
    at: number;
}

/**
 * How many are kept. Enough to look back over a few days of writing, small
 * enough that the settings file stays a settings file.
 */
const KEPT = 50;

export function keptCorrections(): Correction[] {
    try {
        const kept = JSON.parse(String(config().learnHistory || "[]"));
        return Array.isArray(kept) ? kept.filter(c => c?.typed && c?.native) : [];
    } catch {
        // Written by a newer version, or by hand: better empty than thrown.
        return [];
    }
}

/** Keeps a correction, newest first. The same mistake twice is kept twice. */
export function keepCorrection(entry: Correction) {
    set("learnHistory", JSON.stringify([entry, ...keptCorrections()].slice(0, KEPT)));
}

export function forgetCorrections() {
    set("learnHistory", "");
}

export interface Part {
    text: string;
    /** Whether the correction put this here or left it out. */
    changed: boolean;
}

/**
 * Which word of the original each word of the corrected text is, or -1 when the
 * correction put it there. The longest run of words both versions share is
 * found first, so the parts that did not move are recognised as unmoved even
 * when a word is added in the middle.
 */
function aligned(a: string[], b: string[]) {
    // Longest common subsequence, by length only: the table is small because a
    // chat message is short, and the words themselves are compared once.
    const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--)
        for (let j = b.length - 1; j >= 0; j--)
            table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);

    const at: number[] = new Array(b.length).fill(-1);
    let i = 0, j = 0;
    while (j < b.length) {
        if (i < a.length && a[i] === b[j]) at[j++] = i++;
        // A word of the original that the correction dropped has no place in the corrected text.
        else if (i < a.length && table[i + 1][j] >= table[i][j + 1]) i++;
        else j++;
    }

    return at;
}

/** What a correction changed, word by word. */
export function changedWords(before: string, after: string): Part[] {
    const at = aligned(compared(before), compared(after));
    const shown = after.match(WORDS) ?? [];

    return shown.map((text, j) => ({ text, changed: at[j] < 0 }));
}

/** Nothing to show when the correction is the message again. */
export const sameMessage = (before: string, after: string) =>
    compared(before).join(" ") === compared(after).join(" ");

/**
 * A correction that only raised a letter the writer typed in lower case has put
 * the capital back: "i" for "I", "i'll" for "I'll", the first letter of a
 * sentence. The prompt says that is no correction and is not always obeyed, so
 * the writer's case is restored here, letter by letter, on the words that are
 * otherwise the same. A capital the writer typed, and a word the correction
 * replaced, stay as the answer has them. The "why:" line is not the message.
 */
export function keepWritersCase(typed: string, answer: string) {
    const lines = answer.split("\n");
    const reason = lines.length > 1 && WHY.test(lines[lines.length - 1]) ? lines.pop()! : undefined;
    const message = lines.join("\n");

    const was = typed.match(WORDS) ?? [];
    const now = [...message.matchAll(WORDS)];
    const from = aligned(compared(typed), compared(message));

    let fixed = "";
    let end = 0;
    now.forEach((m, j) => {
        const theirs = from[j] < 0 ? undefined : Array.from(was[from[j]]);
        const word = Array.from(m[0]);
        let put = m[0];

        // The same length, so that letter n of one is letter n of the other.
        if (theirs && theirs.length === word.length) {
            put = word.map((c, k) => {
                const mine = theirs[k];
                return hasCase(mine) && mine === mine.toLowerCase() && mine !== mine.toUpperCase()
                    && c !== c.toLowerCase() && c.toLowerCase().replace(/i\u0307/, "i") === mine ? mine : c;
            }).join("");
        }

        fixed += message.slice(end, m.index) + put;
        end = m.index! + m[0].length;
    });

    fixed += message.slice(end);
    return reason === undefined ? fixed : fixed + "\n" + reason;
}
