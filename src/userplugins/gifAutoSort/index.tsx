/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import definePlugin, { OptionType } from "@utils/types";
import { showToast, useState } from "@webpack/common";

import { scanCollections, undoLastMove } from "./apply";
import { ClassifyConfig, parseTerms } from "./classifier";
import { openNearMissModal, openPreviewModal } from "./components/PreviewModal";
import { cl } from "./utils";

const DEFAULT_STRONG = [
    "femboy", "crossdress", "astolfo",
    "maidboy", "catboy", "bunnyboy", "kittenboy",
    "thighhighs", "thigh high", "pleated skirt", "miniskirt"
].join("\n");

const DEFAULT_WEAK = [
    "skirt", "maid", "stockings", "garter", "twink", "androgynous", "cosplay", "outfit"
].join("\n");

const DEFAULT_EXCLUDE = [
    "anime", "manga", "cartoon", "drawing", "illustration", "fanart", "sketch",
    "pixelart", "vtuber", "chibi", "gacha", "minecraft", "roblox", "emoji", "sticker", "comic"
].join("\n");

const DEFAULT_IRL = [
    "irl", "real", "selfie", "webcam", "mirror", "mirrorpic", "bedroom", "tiktok", "pov", "live", "cam"
].join("\n");

const settings = definePluginSettings({
    categoryName: {
        description: "Collection the matched gifs are sorted into. Created on first run.",
        type: OptionType.STRING,
        default: "femboy irl",
    },
    strongTerms: {
        description: "Strong match terms, one per line or comma separated. Three points each. Substring matching, so a root covers its variants.",
        type: OptionType.STRING,
        multiline: true,
        default: DEFAULT_STRONG,
    },
    weakTerms: {
        description: "Weak match terms. One point each.",
        type: OptionType.STRING,
        multiline: true,
        default: DEFAULT_WEAK,
    },
    excludeTerms: {
        description: "Terms that disqualify a gif. Two points against each.",
        type: OptionType.STRING,
        multiline: true,
        default: DEFAULT_EXCLUDE,
    },
    irlTerms: {
        description: "Live action terms. Only used when the IRL requirement is on.",
        type: OptionType.STRING,
        multiline: true,
        default: DEFAULT_IRL,
    },
    minScore: {
        description: "Score a gif needs to qualify. One strong term alone is 3.",
        type: OptionType.NUMBER,
        default: 3,
    },
    requireIrl: {
        description: "Only match gifs whose URL carries a live action term.",
        type: OptionType.BOOLEAN,
        default: false,
    },
    scan: {
        type: OptionType.COMPONENT,
        description: "Scan every collection, review the matches, then sort.",
        component: ScanPanel,
    },
});

function ScanPanel() {
    const [busy, setBusy] = useState(false);

    const scan = async () => {
        const category = settings.store.categoryName.trim();
        if (!category) {
            showToast({ text: "Set a category name first", variant: "critical" });
            return;
        }

        const config: ClassifyConfig = {
            strong: parseTerms(settings.store.strongTerms),
            weak: parseTerms(settings.store.weakTerms),
            exclude: parseTerms(settings.store.excludeTerms),
            irl: parseTerms(settings.store.irlTerms),
            minScore: settings.store.minScore,
            requireIrl: settings.store.requireIrl,
        };

        setBusy(true);
        try {
            const { entries, scanned, nearMisses } = await scanCollections(category, config);
            if (entries.length) openPreviewModal(entries, category, scanned);
            else openNearMissModal(nearMisses, scanned);
        } finally {
            setBusy(false);
        }
    };

    const undo = async () => {
        setBusy(true);
        try {
            const restored = await undoLastMove();
            if (restored) showToast({ text: `Restored ${restored} gifs`, variant: "success" });
            else showToast({ text: "Nothing to undo", variant: "critical" });
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className={cl("panel")}>
            <Button onClick={scan} disabled={busy}>{busy ? "Working" : "Scan and sort"}</Button>
            <Button variant="secondary" onClick={undo} disabled={busy}>Undo last sort</Button>
        </div>
    );
}

export default definePlugin({
    name: "GifAutoSort",
    description: "Scans your gif collections and sorts the ones matching your term lists into a category.",
    authors: [{ name: "killywilly", id: 0n }],
    tags: ["Emotes"],
    settings,
});
