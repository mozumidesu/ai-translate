---
name: providers
description: How AI Translate's provider slots work: order, per-slot keys and models, rate limits counted by slot, when a key is called refused, and settings from before the list. Load before touching core/slots.ts, core/providers.ts, ui/Providers.tsx or ui/ModelPicker.tsx.
---

The full text behind the Providers section of CLAUDE.md.

## Providers

One slot is asked and the rest stand behind it, in their order. A slot is a
provider, a key, a model and an address, and the key and model are kept per
provider **inside the slot**, so switching a slot from one provider to another
and back loses neither. The same provider may stand in two slots: two keys
from two accounts are two quotas, which is why the rate limits are counted by
the slot rather than by the provider's name. Counting them by name would call
the second account spent along with the first.

No key is a Vencord setting any more. A setting is readable by every other
plugin and any code in Discord's window, and Vencord's backup file and Cloud
Sync carry it. On the desktop the main process keeps the keys (`native.ts`),
encrypted with Electron's `safeStorage` in `ai-translate-keys.json` in
Discord's data folder, so Stable, PTB and Canary each keep their own; where
Linux has no keyring Chromium's fixed password is all there is, and where the
system offers no encryption the file holds them as they are, and the Logs say
which. The renderer saves a key, forgets one and names one by reference
(`keyRef`, the slot's id and provider) in a request, and nothing exported from
`native.ts` returns a key but `showAiTranslateKey`, the eye's: every export is
callable by any plugin, so that one asks the person first, in a window of the
system's own (Electron's `dialog`), which a plugin can open but not answer. The
main process words it in the language the renderer names and calls the
provider by what is saved, so the caller chooses no text; one question waits
at a time, and a second call meanwhile gets nothing. A saved key
goes only to its own provider, and Other's only to the server it was saved
with, so changing Other's address to another server asks for the key again and
the page says why. Another plugin can still have a request made with a saved
key and read the answer; it cannot read the key. In a browser there is no such
process: the keys go to a database of their own for discord.com, out of
Vencord's settings, backup and Cloud Sync, but readable by any code on the page.
The field shows a saved key by its last four characters, and a cross beside it
removes it. The eye asks for the rest (`keyToShow` in `core/slots.ts`): on the
desktop through that question, in a browser and in the Telegram app at once,
since nothing there can keep it from the page anyway. Asked for by Ivan on
7 December 2026, who chose the question over handing the key back unasked.
Hidden again, or the page closed, it goes back to its four characters. See
`core/vault.ts` and `keystore.ts`.

A key is cleaned of every space and invisible character, `\s` and `\p{Cf}`,
when it is saved, so the field shows it clean, and again where it is read, so a
key saved before the cleaning is clean too: no provider's key holds either, and
a paste once brought a no-break space along that Groq refused. Other's
address is only trimmed at its ends.

Other is any OpenAI-compatible API at an address of the slot's own. It was "Any
OpenAI-compatible" until November 2026 and kept its id, `openai`, which is what
saved slots, the settings from before the list and the Telegram app's storage
carry: nothing saved had to move, and an older build going back still reads it.
In a sentence it is called by the host of its address, "openrouter.ai did not
accept this key", since the word Other names nobody and two slots can each hold
one; over its key it is "API key — Other", its label in the list. The line under
its address says what it takes, under the field rather than in it, where typing
would hide it.

Anthropic keeps its own API, `/v1/messages` with `x-api-key`, although Other at
`https://api.anthropic.com/v1` would work: measured on 21 November 2026, that
layer takes the key as Bearer on chat completions and on the model list alike,
and answers in OpenAI's shapes. Anthropic's own page calls it a way to test and
compare models, "not considered a long-term or production-ready solution", and
through it prompt caching is unavailable and `reasoning_effort` is ignored. The
native API has both, and this plugin's prompt is kept byte-identical so that a
provider can cache it.

Every request asks for a temperature of 0.2. Claude from 4.7 on takes none but
its own and answers it with a 400, as Anthropic documents; a 400 that names the
temperature makes `sendChat` ask again without one, whatever the provider, and
remember that address and model, so the next message goes without one at once.
The wording of Claude's refusal was not measured: no Anthropic key was at hand.

A red line under a key appears only when the provider said the key is wrong,
and only once the field has been left. `keyVerdict` in `core/providers.ts`
decides, one rule for the Vencord page, `web/` and the Telegram panel: a 401 is
a bad key by its status, a 400 or a 403 only when the answer says so (Gemini
answers a wrong key with 400 API_KEY_INVALID). A 403 is just as often a network
or a country turned away: Groq's bare "Forbidden" or the "Access denied" page in
front of it, OpenAI's unsupported_country_region_territory, Gemini's 400 "User
location is not supported". Those are "blocked", which gets its own line under
the key and its own hint under the model list, not in red. Nothing is said about
an empty key, a timeout, a rate limit or an outage, because none of those is the
key's fault. A translation that meets the same answers uses the same verdict: a
wrong key is said as one, a refused network is said as the network (the provider's
own words when it has any beyond "Forbidden"), and never as "usually temporary".
One 401 is said further, and stays a bad key and red: Z.ai answers a value it
does not take for an API key at all, such as another value copied from its page,
with "token expired or incorrect", where a key of the right shape that it does
not know gets a numbered failure. `notAnApiKey` in `core/providers.ts` tells the
first, and the line under the key, the key check's line in the Logs and a
translation's notice say to copy the whole Standard API Key from z.ai, API Keys.
Nothing refuses a key locally for its shape: z.ai documents no key format, so no
length is stated either.
`test/keys.mjs` holds each provider's real answer to a wrong key.

The check is the same request the model list needs, so it costs one request, not
two, and `checkKey` in `core/slots.ts` writes it to the log: the provider, the
status and its answer, with the key taken out.

Settings from before the list are still read: `provider`, `fallbackProvider`
and the per-provider keys answer whenever no list has been written yet. That
is what a copy that has never opened the page uses, and it is what the
standalone `web/` build and every test hand over, so none of them had to change.
