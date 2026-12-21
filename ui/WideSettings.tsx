/*
 * AI Translate — open settings in their own native Discord dialog.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import { Button } from "@components/Button";
import { PluginSettingComponentProps } from "@utils/types";
import { RenderModalProps } from "@vencord/discord-types";
import { Modal, openModal } from "@webpack/common";

import { t } from "../core/locales";
import { SettingsPage } from "./SettingsPage";

export function WideSettings(props: RenderModalProps) {
    return (
        <Modal {...props} size="xl" title="AI Translate">
            <div className="vc-aitrans-wide-settings">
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
