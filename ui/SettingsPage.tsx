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

/** Find the existing Vencord scroller, not the document behind the modal. */
export function settingsScroller(element: HTMLElement): HTMLElement | null {
    for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
        if (/^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) return node;
    }
    return null;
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
    const nav = useRef<HTMLElement>(null);
    const [active, setActive] = useState<Section>("providers");
    const values = settings.use(fieldKeys);

    useEffect(() => localizeHeadings(root.current), [values.locale]);

    useEffect(() => {
        const page = root.current;
        if (!page) return;
        const scroll = settingsScroller(page);
        const dialog = page.closest(".vc-settings-modal-content")?.closest<HTMLElement>('[role="dialog"]');
        if (!scroll) return;
        // Adapt only this plugin's own dialog. Unknown host markup keeps Vencord's width.
        dialog?.classList.add("vc-aitrans-settings-dialog");

        let pending: number | undefined;
        function readPosition() {
            pending = undefined;
            if (!page || !scroll) return;
            const y = scroll.getBoundingClientRect().top + 16 + (compact(nav.current) ? nav.current!.offsetHeight : 0);
            const atEnd = scroll.scrollTop > 0 && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2;
            const tops = sections.map(key => heading(page, key)?.getBoundingClientRect().top ?? Infinity);
            setActive(sections[activeSection(tops, y, atEnd)] ?? "providers");
        }
        const refresh = () => { if (pending === undefined) pending = requestAnimationFrame(readPosition); };
        const resize = new ResizeObserver(refresh);
        resize.observe(page);
        resize.observe(scroll);
        scroll.addEventListener("scroll", refresh, { passive: true });
        refresh();
        return () => {
            scroll.removeEventListener("scroll", refresh);
            resize.disconnect();
            dialog?.classList.remove("vc-aitrans-settings-dialog");
            if (pending !== undefined) cancelAnimationFrame(pending);
        };
    }, []);

    function compact(el: HTMLElement | null) {
        return !!el && getComputedStyle(el).getPropertyValue("--vc-aitrans-nav-inline").trim() === "1";
    }

    function jump(id: Section) {
        const page = root.current;
        const scroll = page && settingsScroller(page);
        const destination = page && heading(page, id);
        if (!destination) return;
        setActive(id);
        if (!scroll) {
            destination.scrollIntoView({ block: "start" });
        } else {
            const belowNav = compact(nav.current) ? nav.current!.offsetHeight : 0;
            const top = destination.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop - belowNav - 12;
            scroll.scrollTo({ top, behavior: "instant" });
        }
        destination.focus({ preventScroll: true });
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

    return <div ref={root} className="vc-aitrans-settings-page" dir={isRightToLeft() ? "rtl" : "ltr"}>
        <div className="vc-aitrans-settings-rail">
            <nav ref={nav} aria-label={t("modal.settings")} className="vc-aitrans-settings-nav">
                {sections.map(key => <button key={key} type="button" aria-current={active === key ? "location" : undefined} onClick={() => jump(key)}>
                    {t(`section.${key}`)}
                </button>)}
            </nav>
        </div>
        <div className="vc-aitrans-settings-groups">
            {section("providers", <Providers />)}
            {section("behaviour", <>{choice("mode")}{choice("onError")}{toggle("explain")}{toggle("aiLearn")}{values.aiLearn && <LearnPanel />}</>)}
            {section("translation", <>{choice("gender")}{choice("formality")}{toggle("useContext")}{text("glossary")}{text("extraInstructions")}<KeepHelp /></>)}
            {section("look", <>{choice("locale")}{toggle("showOriginal")}</>)}
            <LogsPanel />
        </div>
    </div>;
}
