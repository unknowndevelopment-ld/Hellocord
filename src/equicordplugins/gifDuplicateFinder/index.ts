/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { setGifCategoryFeature } from "@equicordplugins/favoriteGifCategories";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "GIF Duplicate Finder",
    description: "Scans animation pixels in the background to find duplicate favorite GIFs and keep the newest copy.",
    authors: [Devs.UnknownDevelopment],
    tags: ["Emotes", "Utility"],
    dependencies: ["GIF Categories"],
    enabledByDefault: true,
    start() {
        setGifCategoryFeature("duplicateFinder", true);
    },
    stop() {
        setGifCategoryFeature("duplicateFinder", false);
    }
});
