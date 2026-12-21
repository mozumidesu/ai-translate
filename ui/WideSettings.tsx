/*
 * AI Translate — open settings in their own native Discord dialog.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import { Button } from "@components/Button";
import { PluginSettingComponentProps } from "@utils/types";
import { RenderModalProps } from "@vencord/discord-types";
import { Modal, openModal, useLayoutEffect, useRef } from "@webpack/common";

import { t } from "../core/locales";
import { FeedbackLinks } from "./Feedback";
import { SettingsPage } from "./SettingsPage";

export function WideSettings(props: RenderModalProps) {
    const scroller = useRef<HTMLDivElement>(null);
    const root = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        const view = scroller.current;
        const frame = root.current;
        if (!view || !frame) return;

        const size = "--vc-aitrans-settings-height";
        let pending: number | undefined;
        function fit() {
            pending = undefined;
            if (!view || !frame || !view.clientHeight) return;
            const pane = frame.querySelector(".vc-aitrans-settings-page");
            if (!(pane instanceof HTMLElement)) return;
            const spill = view.scrollHeight - view.clientHeight;
            // Do not resize a fitting, auto-sized Discord scroller (a feedback
            // loop). Only take away the pixels that would scroll the shell.
            if (spill > 0) {
                const height = pane.offsetHeight;
                const next = Math.max(0, height - spill - 1);
                if (next < height) frame.style.setProperty(size, next + "px");
            }
        }
        const readSoon = () => { if (pending === undefined) pending = requestAnimationFrame(fit); };
        const resize = () => { frame.style.removeProperty(size); readSoon(); };
        const observer = new ResizeObserver(readSoon);
        observer.observe(view);
        window.addEventListener("resize", resize);
        readSoon();
        return () => {
            observer.disconnect();
            window.removeEventListener("resize", resize);
            if (pending !== undefined) cancelAnimationFrame(pending);
            frame.style.removeProperty(size);
        };
    }, []);

    return (
        <Modal {...props} size="xl" title="AI Translate" scrollerRef={scroller}>
            <div ref={root} className="vc-aitrans-wide-settings">
                <div className="vc-aitrans-header-links"><FeedbackLinks /></div>
                <SettingsPage />
            </div>
        </Modal>
    );
}

export function openWideSettings() {
    return openModal(props => <WideSettings {...props} />);
}

export function SettingsEntry({ closePluginSettings }: PluginSettingComponentProps) {
    // When hosted outside Vencord's plugin dialog, the settings still work inline.
    if (!closePluginSettings) return <SettingsPage />;
    return (
        <Button size="medium" variant="primary" onClick={() => {
            openWideSettings();
            closePluginSettings();
        }}>
            {t("panel.allSettings")}
        </Button>
    );
}
