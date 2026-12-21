/*
 * AI Translate — one scrolling settings page with section navigation.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useRef, useState } from "@webpack/common";

import { isRightToLeft, t } from "../core/locales";
import { settings } from "../settings";
import { KeepHelp } from "./KeepHelp";
import { LearnPanel } from "./LearnPanel";
import { LogsPanel } from "./Logs";
import { localizeHeadings } from "./ModalHeadings";
import { Providers } from "./Providers";

const sections = ["providers", "behaviour", "translation", "look"] as const;
type Section = typeof sections[number];
const selectKeys = ["mode", "onError", "gender", "formality", "locale"] as const;
const toggleKeys = ["explain", "aiLearn", "useContext", "showOriginal"] as const;
const textKeys = ["glossary", "extraInstructions"] as const;
type Field = typeof selectKeys[number] | typeof toggleKeys[number] | typeof textKeys[number];
type Values = typeof settings.store;
const fieldKeys: Field[] = [...selectKeys, ...toggleKeys, ...textKeys];

function write<K extends Field>(key: K, value: Values[K]) {
    settings.store[key] = value;
}

/** Native scroller is used only to size the settings frame. */
function hostViewport(content: HTMLElement): HTMLElement | null {
    const dialog = content.closest('[role="dialog"]');
    let nearest: HTMLElement | null = null;
    for (let node = content.parentElement; node && node !== dialog && node !== document.body; node = node.parentElement) {
        if (!/^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) continue;
        nearest ??= node;
        if (node.scrollHeight > node.clientHeight + 1) return node;
    }
    return nearest;
}

function heading(root: HTMLElement, section: Section) {
    return root.querySelector<HTMLElement>(`[data-ait-section="${section}"]`);
}

/** When the whole last group cannot reach the top, it still becomes current at the bottom. */
export function activeSection(tops: number[], boundary: number, atEnd: boolean) {
    if (atEnd) return Math.max(0, tops.length - 1);
    let active = 0;
    for (let i = 1; i < tops.length; i++) if (tops[i] <= boundary) active = i;
    return active;
}

export function SettingsPage() {
    const root = useRef<HTMLDivElement>(null);
    const groups = useRef<HTMLDivElement>(null);
    const lastJump = useRef<{ id: Section; top: number } | null>(null);
    const [active, setActive] = useState<Section>("providers");
    const values = settings.use(fieldKeys);

    useEffect(() => localizeHeadings(root.current), [values.locale]);

    useEffect(() => {
        const page = root.current;
        const scroll = groups.current;
        if (!page || !scroll) return;

        const content = page.closest<HTMLElement>(".vc-settings-modal-content");
        const host = content && hostViewport(content);
        let frame: number | undefined;
        let sizeDirty = true;

        function update() {
            frame = undefined;
            if (!page || !scroll) return;
            if (sizeDirty && host && content) {
                const bottom = host.getBoundingClientRect().top + host.clientTop + host.clientHeight;
                const origin = page.getBoundingClientRect().top + host.scrollTop;
                const padding = parseFloat(getComputedStyle(content).paddingBlockEnd) || 0;
                const height = Math.floor(bottom - origin - padding - 4);
                // CSS supplies a default while the host is hidden or unknown.
                if (height > 0) {
                    const value = Math.max(224, height) + "px";
                    if (page.style.getPropertyValue("--vc-aitrans-settings-height") !== value)
                        page.style.setProperty("--vc-aitrans-settings-height", value);
                }
            }
            sizeDirty = false;
            const requested = lastJump.current;
            if (requested && Math.abs(scroll.scrollTop - requested.top) <= 1) {
                setActive(requested.id);
                return;
            }
            lastJump.current = null;
            const y = scroll.getBoundingClientRect().top + 8;
            const atEnd = scroll.scrollTop > 0 && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2;
            const tops = sections.map(key => heading(page, key)?.getBoundingClientRect().top ?? Infinity);
            setActive(sections[activeSection(tops, y, atEnd)] ?? "providers");
        }

        const readSoon = () => { if (frame === undefined) frame = requestAnimationFrame(update); };
        const fitSoon = () => { sizeDirty = true; readSoon(); };
        const onScrollIntent = () => { lastJump.current = null; readSoon(); };
        const onKey = (event: KeyboardEvent) => {
            if (event.target === scroll && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) onScrollIntent();
        };
        const resize = new ResizeObserver(fitSoon);
        if (host) resize.observe(host);
        if (content) {
            resize.observe(content);
            for (const before of content.children) {
                if (before.contains(page)) break;
                resize.observe(before);
            }
        }
        resize.observe(scroll);
        for (const card of scroll.children) resize.observe(card);
        scroll.addEventListener("scroll", readSoon, { passive: true });
        scroll.addEventListener("wheel", onScrollIntent, { passive: true });
        scroll.addEventListener("touchstart", onScrollIntent, { passive: true });
        scroll.addEventListener("keydown", onKey);
        window.addEventListener("resize", fitSoon, { passive: true });
        fitSoon();
        return () => {
            scroll.removeEventListener("scroll", readSoon);
            scroll.removeEventListener("wheel", onScrollIntent);
            scroll.removeEventListener("touchstart", onScrollIntent);
            scroll.removeEventListener("keydown", onKey);
            window.removeEventListener("resize", fitSoon);
            resize.disconnect();
            if (frame !== undefined) cancelAnimationFrame(frame);
        };
    }, []);

    function jump(id: Section) {
        const page = root.current;
        const scroll = groups.current;
        const destination = page && heading(page, id);
        if (!destination || !scroll) return;
        const top = destination.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop - 5;
        scroll.scrollTo({ top, behavior: "instant" });
        // The last two headings may share the same clamped scroll position.
        lastJump.current = { id, top: scroll.scrollTop };
        destination.focus({ preventScroll: true });
        setActive(id);
    }

    function choice(key: typeof selectKeys[number]) {
        const def = settings.def[key];
        return <label className="vc-aitrans-setting-row">
            <span><strong>{def.displayName}</strong><small>{def.description}</small></span>
            <select className="vc-aitrans-setting-input" value={values[key] ?? def.default} onChange={event => {
                const option = def.options.find(row => String(row.value) === event.currentTarget.value);
                if (option) write(key, option.value as Values[typeof key]);
            }}>
                {def.options.map(row => <option key={String(row.value)} value={row.value}>{row.label}</option>)}
            </select>
        </label>;
    }

    function toggle(key: typeof toggleKeys[number]) {
        const def = settings.def[key];
        return <label className="vc-aitrans-setting-row vc-aitrans-setting-toggle">
            <span><strong>{def.displayName}</strong><small>{def.description}</small></span>
            <input type="checkbox" role="switch" checked={values[key] ?? def.default} onChange={event => write(key, event.currentTarget.checked)} />
        </label>;
    }

    function text(key: typeof textKeys[number]) {
        const def = settings.def[key];
        return <label className="vc-aitrans-setting-row vc-aitrans-setting-stacked">
            <span><strong>{def.displayName}</strong><small>{def.description}</small></span>
            <input className="vc-aitrans-setting-input" value={values[key] ?? def.default} onChange={event => write(key, event.currentTarget.value)} />
        </label>;
    }

    function section(key: Section, content: React.ReactNode) {
        return <section className="vc-aitrans-settings-card">
            <h4 data-ait-section={key} tabIndex={-1}>{t(`section.${key}`)}</h4>
            {content}
        </section>;
    }

    return <div className="vc-aitrans-settings-layout"><div ref={root} className="vc-aitrans-settings-page" dir={isRightToLeft() ? "rtl" : "ltr"}>
        <div className="vc-aitrans-settings-rail">
            <nav aria-label={t("modal.settings")} className="vc-aitrans-settings-nav">
                {sections.map(key => <button key={key} type="button" aria-current={active === key ? "location" : undefined} onClick={() => jump(key)}>
                    {t(`section.${key}`)}
                </button>)}
            </nav>
        </div>
        <div ref={groups} className="vc-aitrans-settings-groups" role="region" aria-label={t("modal.settings")} tabIndex={0}>
            {section("providers", <Providers />)}
            {section("behaviour", <>{choice("mode")}{choice("onError")}{toggle("explain")}{toggle("aiLearn")}{values.aiLearn && <LearnPanel />}</>)}
            {section("translation", <>{choice("gender")}{choice("formality")}{toggle("useContext")}{text("glossary")}{text("extraInstructions")}<KeepHelp /></>)}
            {section("look", <>{choice("locale")}{toggle("showOriginal")}</>)}
            <LogsPanel />
        </div>
    </div></div>;
}
