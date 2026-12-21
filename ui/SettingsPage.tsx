/*
 * AI Translate — one scrolling settings page with section navigation.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { FormSwitch } from "@components/FormSwitch";
import { React, Select, useEffect, useRef, useState } from "@webpack/common";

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

/** Only measure scroll containers belonging to the enclosing settings dialog. */
function hostViewports(page: HTMLElement): HTMLElement[] {
    const dialog = page.closest('[role="dialog"]');
    if (!dialog || !page.closest(".vc-settings-modal-content")) return [];
    const hosts: HTMLElement[] = [];
    for (let node = page.parentElement; node && dialog.contains(node); node = node.parentElement) {
        if (/^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) hosts.push(node);
        if (node === dialog) break;
    }
    return hosts;
}

export function remainingSettingsHeight(pageHeight: number, spill: number) {
    return spill > 0 ? Math.max(0, pageHeight - spill - 1) : pageHeight;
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
    const fieldId = React.useId();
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
        const hosts = hostViewports(page);
        let frame: number | undefined;
        let sizeDirty = true;

        function update() {
            frame = undefined;
            if (!page || !scroll) return;
            if (sizeDirty) {
                // Both size containers used to capture Discord's position:fixed dropdowns.
                // Keep the responsive breakpoints without creating a containing block.
                const width = page.clientWidth;
                page.toggleAttribute("data-ait-compact", width <= 530);
                page.toggleAttribute("data-ait-small-nav", width <= 435);
                // The pane has four pixels of inline padding on each side.
                page.toggleAttribute("data-ait-stack-providers", scroll.clientWidth <= 518);
            }
            if (sizeDirty && !page.hasAttribute("data-ait-native-scroll")) {
                const spill = hosts.reduce((max, host) => host.clientHeight
                    ? Math.max(max, host.scrollHeight - host.clientHeight) : max, 0);
                if (spill > 0 && page.offsetHeight > 0) {
                    const next = remainingSettingsHeight(page.offsetHeight, spill);
                    const navigation = page.querySelector<HTMLElement>(".vc-aitrans-settings-nav");
                    const stacked = page.hasAttribute("data-ait-compact");
                    const minimum = Math.max(168, (navigation?.offsetHeight ?? 0) + (stacked ? 90 : 6));
                    if (next < minimum) {
                        // At very short heights, the native scroller is simpler
                        // than a second pane with only a sliver of usable space.
                        page.setAttribute("data-ait-native-scroll", "");
                    } else {
                        page.style.setProperty("--vc-aitrans-settings-height", next + "px");
                    }
                    sizeDirty = true;
                    if (next >= minimum) frame = requestAnimationFrame(update);
                    return;
                }
            }
            sizeDirty = false;
            if (page.hasAttribute("data-ait-native-scroll")) return;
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
        const windowResize = () => {
            page.style.removeProperty("--vc-aitrans-settings-height");
            page.removeAttribute("data-ait-native-scroll");
            fitSoon();
        };
        const onScrollIntent = () => { lastJump.current = null; readSoon(); };
        const onKey = (event: KeyboardEvent) => {
            if (event.target === scroll && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) onScrollIntent();
        };
        const resize = new ResizeObserver(fitSoon);
        for (const host of hosts) resize.observe(host);
        if (content) {
            resize.observe(content);
            for (const before of content.children) {
                if (before.contains(page)) break;
                resize.observe(before);
            }
        }
        resize.observe(page);
        resize.observe(scroll);
        for (const card of scroll.children) resize.observe(card);
        scroll.addEventListener("scroll", readSoon, { passive: true });
        scroll.addEventListener("wheel", onScrollIntent, { passive: true });
        scroll.addEventListener("touchstart", onScrollIntent, { passive: true });
        scroll.addEventListener("keydown", onKey);
        window.addEventListener("resize", windowResize, { passive: true });
        fitSoon();
        return () => {
            scroll.removeEventListener("scroll", readSoon);
            scroll.removeEventListener("wheel", onScrollIntent);
            scroll.removeEventListener("touchstart", onScrollIntent);
            scroll.removeEventListener("keydown", onKey);
            window.removeEventListener("resize", windowResize);
            resize.disconnect();
            if (frame !== undefined) cancelAnimationFrame(frame);
        };
    }, []);

    function jump(id: Section) {
        const page = root.current;
        const scroll = groups.current;
        const destination = page && heading(page, id);
        if (!destination || !scroll) return;
        if (page.hasAttribute("data-ait-native-scroll")) {
            destination.scrollIntoView({ block: "start", behavior: "instant" });
            destination.focus({ preventScroll: true });
            setActive(id);
            return;
        }
        const top = destination.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop - 5;
        scroll.scrollTo({ top, behavior: "instant" });
        // The last two headings may share the same clamped scroll position.
        lastJump.current = { id, top: scroll.scrollTop };
        destination.focus({ preventScroll: true });
        setActive(id);
    }

    function choice(key: typeof selectKeys[number]) {
        const def = settings.def[key];
        const value = values[key] ?? def.default;
        const id = `${fieldId}-${key}`;
        // Vencord types this ARIA attribute as boolean; Discord expects an id.
        const label = { "aria-labelledby": id } as unknown as Pick<React.ComponentProps<typeof Select>, "aria-labelledby">;
        return <div className="vc-aitrans-setting-row">
            <span><strong id={id}>{def.displayName}</strong><small>{def.description}</small></span>
            <Select
                {...label}
                options={def.options}
                select={selected => {
                    const option = def.options.find(row => String(row.value) === String(selected));
                    if (option) write(key, option.value as Values[typeof key]);
                }}
                isSelected={selected => String(selected) === String(value)}
                serialize={String}
                closeOnSelect
                maxVisibleItems={5}
            />
        </div>;
    }

    function toggle(key: typeof toggleKeys[number]) {
        const def = settings.def[key];
        return <FormSwitch
            className="vc-aitrans-setting-switch"
            title={def.displayName}
            description={def.description}
            value={values[key] ?? def.default}
            onChange={checked => write(key, checked)}
            hideBorder
        />;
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
