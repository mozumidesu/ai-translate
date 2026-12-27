/*
 * AI Translate — one scrolling settings page with section navigation.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { FormSwitch } from "@components/FormSwitch";
import { React, Select, TextInput, useEffect, useRef, useState } from "@webpack/common";

import { isRightToLeft, t } from "../core/locales";
import { sendsWatched } from "../sent-link";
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
    const lastJump = useRef<{ id: Section; top: number; frame?: number } | null>(null);
    const [active, setActive] = useState<Section>("providers");
    const values = settings.use(fieldKeys);

    useEffect(() => localizeHeadings(root.current), [values.locale]);

    function cancelJump() {
        const frame = lastJump.current?.frame;
        if (frame !== undefined) cancelAnimationFrame(frame);
        lastJump.current = null;
    }

    useEffect(() => {
        const page = root.current;
        const scroll = groups.current;
        if (!page || !scroll) return;

        const content = page.closest<HTMLElement>(".vc-settings-modal-content");
        const hosts = hostViewports(page);
        let frame: number | undefined;
        let sizeDirty = true;
        // A footer update can move the physical end without moving the last
        // settings group. Retain the position that was already reached, not
        // every position where the last group happens to fit on screen.
        let endAnchor: { viewport: HTMLElement; top: number } | undefined;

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
                    const rail = page.querySelector<HTMLElement>(".vc-aitrans-settings-rail");
                    const navigation = page.querySelector<HTMLElement>(".vc-aitrans-settings-nav");
                    const contentHeight = rail && navigation
                        ? Math.ceil(navigation.getBoundingClientRect().bottom - rail.getBoundingClientRect().top)
                        : 0;
                    const stacked = page.hasAttribute("data-ait-compact");
                    const minimum = Math.max(168, contentHeight + (stacked ? 90 : 6));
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
            const viewport = page.hasAttribute("data-ait-native-scroll") ? hosts[0] : scroll;
            if (!viewport) return;
            const viewportTop = viewport.getBoundingClientRect().top + viewport.clientTop;
            const y = viewportTop + 8;
            const last = heading(page, sections[sections.length - 1])?.parentElement?.getBoundingClientRect();
            const settingsEndVisible = last && last.bottom > last.top && last.bottom <= viewportTop + viewport.clientHeight + 2;
            const atPhysicalEnd = viewport.scrollTop > 0 && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 2;
            if (endAnchor && (endAnchor.viewport !== viewport || viewport.scrollTop < endAnchor.top - 2 || !settingsEndVisible)) endAnchor = undefined;
            if (atPhysicalEnd) endAnchor ??= { viewport, top: viewport.scrollTop };
            const atEnd = atPhysicalEnd || !!endAnchor;

            const requested = lastJump.current;
            if (requested && (requested.frame !== undefined || Math.abs(viewport.scrollTop - requested.top) <= 1)) {
                setActive(requested.id);
                return;
            }
            lastJump.current = null;
            const tops = sections.map(key => heading(page, key)?.getBoundingClientRect().top ?? Infinity);
            setActive(sections[activeSection(tops, y, atEnd)] ?? "providers");
        }

        const readSoon = () => { if (frame === undefined) frame = requestAnimationFrame(update); };
        const fitSoon = () => { sizeDirty = true; readSoon(); };
        const windowResize = () => {
            cancelJump();
            endAnchor = undefined;
            page.style.removeProperty("--vc-aitrans-settings-height");
            page.removeAttribute("data-ait-native-scroll");
            fitSoon();
        };
        const onScrollIntent = () => { cancelJump(); readSoon(); };
        const onKey = (event: KeyboardEvent) => {
            if (event.target === event.currentTarget && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) onScrollIntent();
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
        const scrollports = [scroll, ...hosts];
        for (const viewport of scrollports) {
            viewport.addEventListener("scroll", readSoon, { passive: true });
            viewport.addEventListener("wheel", onScrollIntent, { passive: true });
            viewport.addEventListener("pointerdown", onScrollIntent, { passive: true });
            viewport.addEventListener("keydown", onKey);
        }
        window.addEventListener("resize", windowResize, { passive: true });
        fitSoon();
        return () => {
            for (const viewport of scrollports) {
                viewport.removeEventListener("scroll", readSoon);
                viewport.removeEventListener("wheel", onScrollIntent);
                viewport.removeEventListener("pointerdown", onScrollIntent);
                viewport.removeEventListener("keydown", onKey);
            }
            cancelJump();
            window.removeEventListener("resize", windowResize);
            resize.disconnect();
            if (frame !== undefined) cancelAnimationFrame(frame);
        };
    }, []);

    function jump(id: Section) {
        const page = root.current;
        const scroll = groups.current;
        const destination = page && heading(page, id);
        if (!page || !destination || !scroll) return;
        cancelJump();
        const viewport = page.hasAttribute("data-ait-native-scroll") ? hostViewports(page)[0] : scroll;
        setActive(id);
        if (!viewport) {
            destination.scrollIntoView({ block: "start", behavior: "instant" });
            destination.focus({ preventScroll: true });
            return;
        }

        const from = viewport.scrollTop;
        const inset = viewport === scroll ? 4 : 14;
        const offset = destination.getBoundingClientRect().top - viewport.getBoundingClientRect().top - viewport.clientTop - inset;
        const max = viewport.scrollHeight - viewport.clientHeight;
        // The narrow layout starts with the title in the scroll pane.
        const target = id === "providers" && viewport === scroll ? 0 : Math.max(0, Math.min(max, from + offset));
        // Keep the clicked section selected throughout the jump, even when two
        // short sections share the same final scroll position.
        const request: NonNullable<typeof lastJump.current> = { id, top: target };
        lastJump.current = request;
        destination.focus({ preventScroll: true });
        const land = (top: number) => viewport.scrollTo({ top, behavior: "instant" });
        if (Math.abs(target - from) < 2 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            land(target);
            request.top = viewport.scrollTop;
            return;
        }

        const start = performance.now();
        const duration = Math.min(290, 175 + Math.abs(target - from) * 0.1);
        function step(now: number) {
            const progress = Math.min(1, (now - start) / duration);
            const eased = 1 - (1 - progress) ** 3;
            land(from + (target - from) * eased);
            if (progress < 1) {
                request.frame = requestAnimationFrame(step);
            } else {
                request.frame = undefined;
                request.top = viewport.scrollTop;
            }
        }
        request.frame = requestAnimationFrame(step);
    }

    function choice(key: typeof selectKeys[number]) {
        const def = settings.def[key];
        const value = values[key] ?? def.default;
        const id = `${fieldId}-${key}`;
        // Vencord types this ARIA attribute as boolean; Discord expects an id.
        const label = { "aria-labelledby": id } as unknown as Pick<React.ComponentProps<typeof Select>, "aria-labelledby">;
        // The failure choices explain a consequence; give them room without
        // changing their wording or taking over Discord's native dropdown.
        const row = key === "onError" ? "vc-aitrans-setting-row vc-aitrans-setting-stacked" : "vc-aitrans-setting-row";
        return <div className={row}>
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
        // Show Original stays paused, its saved choice kept, while no send can be linked to its message.
        const paused = key === "showOriginal" && !sendsWatched();
        return <FormSwitch
            className="vc-aitrans-setting-switch"
            title={def.displayName}
            description={def.description}
            value={paused ? false : values[key] ?? def.default}
            disabled={paused}
            onChange={checked => { if (!paused) write(key, checked); }}
            hideBorder
        />;
    }

    function text(key: typeof textKeys[number]) {
        const def = settings.def[key];
        const id = `${fieldId}-${key}`;
        return <div className="vc-aitrans-setting-row vc-aitrans-setting-stacked">
            <span><label htmlFor={id}><strong>{def.displayName}</strong></label><small id={`${id}-description`}>{def.description}</small></span>
            <TextInput
                id={id}
                type="text"
                aria-describedby={`${id}-description`}
                fullWidth
                maxLength={null}
                value={values[key] ?? def.default}
                onChange={value => write(key, value)}
            />
        </div>;
    }

    function section(key: Section, content: React.ReactNode) {
        return <section className="vc-aitrans-settings-card" data-ait-group={key}>
            <h4 data-ait-section={key} tabIndex={-1}>{t(`section.${key}`)}</h4>
            {content}
        </section>;
    }

    return <div className="vc-aitrans-settings-layout"><div ref={root} className="vc-aitrans-settings-page" data-ait-rows="list" dir={isRightToLeft() ? "rtl" : "ltr"}>
        <div className="vc-aitrans-settings-rail">
            <h3 className="vc-aitrans-settings-title vc-aitrans-settings-title-rail">{t("modal.settings")}</h3>
            <nav aria-label={t("modal.settings")} className="vc-aitrans-settings-nav">
                {sections.map(key => <button key={key} type="button" aria-current={active === key ? "location" : undefined} onClick={() => jump(key)}>
                    {t(`section.${key}`)}
                </button>)}
            </nav>
        </div>
        <div ref={groups} className="vc-aitrans-settings-groups" role="region" aria-label={t("modal.settings")} tabIndex={0}>
            <h3 className="vc-aitrans-settings-title vc-aitrans-settings-title-pane">{t("modal.settings")}</h3>
            {section("providers", <Providers />)}
            {section("behaviour", <>{choice("mode")}{choice("onError")}{toggle("explain")}{toggle("aiLearn")}{values.aiLearn && <LearnPanel />}</>)}
            {section("translation", <>{choice("gender")}{choice("formality")}{toggle("useContext")}{text("glossary")}{text("extraInstructions")}<KeepHelp /></>)}
            {section("look", <>{choice("locale")}{toggle("showOriginal")}</>)}
            <LogsPanel />
        </div>
    </div></div>;
}
