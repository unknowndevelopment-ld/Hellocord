/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { build } from "esbuild";
import puppeteer from "puppeteer-core";

const mocks = `
    const harness = globalThis.scanHarness = { gifs: {}, notifications: [], toasts: [], errors: [], pending: null };
    export const Devs = { UnknownDevelopment: {} };
    export const OptionType = { STRING: 0 };
    export default plugin => plugin;
    export const definePluginSettings = () => ({ store: { data: "{}" } });
    export class Logger { error(...args) { harness.errors.push(args); } }
    export const showToast = value => harness.toasts.push(value);
    export const showNotification = value => { harness.notifications.push(value); return Promise.resolve(); };
    export const UserSettingsActionCreators = { FrecencyUserSettingsActionCreators: {
        getCurrentValue: () => ({ favoriteGifs: { gifs: harness.gifs } })
    } };
    export function findDuplicateGroups(entries, signal, progress) {
        return new Promise((resolve, reject) => {
            harness.pending = { entries, signal, progress, resolve };
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
    }
`;
const source = await readFile(new URL("../../src/equicordplugins/favoriteGifCategories/index.tsx", import.meta.url), "utf8");
const bundle = await build({
    stdin: {
        contents: source + `
            export const lifecycle = {
                start: showDuplicates,
                process: processCards,
                setView(category, query) { selectedCategory = category; categoryQuery = query; },
                state: () => ({
                    running: duplicateScan !== null,
                    progress: duplicateProgress,
                    groups: duplicateGroups,
                    selectedCategory,
                    categoryQuery
                })
            };
        `,
        loader: "tsx",
        sourcefile: "index.tsx"
    },
    tsconfigRaw: {},
    bundle: true,
    write: false,
    format: "iife",
    globalName: "gifBackground",
    plugins: [{
        name: "discord-environment",
        setup(builder) {
            builder.onResolve({ filter: /^(?:@api\/|@utils\/|@webpack\/|\.\/duplicates$)/ }, () => ({ path: "environment", namespace: "test" }));
            builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({ contents: mocks }));
        }
    }]
});
const userDataDir = await mkdtemp(join(tmpdir(), "equicord-gif-background-"));
let browser = null;
after(async () => {
    await browser?.close();
    await rm(userDataDir, { recursive: true, force: true });
});
browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
    userDataDir,
    headless: true,
    pipe: true,
    timeout: 15000,
    args: ["--no-first-run", "--disable-background-networking", "--no-sandbox", "--disable-gpu"]
});

async function scanPage(context) {
    const page = await browser.newPage();
    context.after(() => page.close());
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(() => {
        scanHarness.gifs = {
            older: { src: "https://media.tenor.com/older/clip.gif", order: 1 },
            newer: { src: "https://media.tenor.com/newer/clip.gif", order: 2 }
        };
        gifBackground.setGifCategoryFeature("duplicateFinder", true);
        globalThis.scanPromise = gifBackground.lifecycle.start();
    });
    return page;
}

test("a background scan keeps its controller and progress when Favorites closes", async context => {
    const page = await scanPage(context);
    const result = await page.evaluate(async () => {
        const { pending } = scanHarness;
        pending.progress(1, 2);
        gifBackground.lifecycle.process();
        const closed = { ...gifBackground.lifecycle.state(), aborted: pending.signal.aborted };
        document.body.innerHTML = '<div class="favoritesHeader"><input type="search" aria-label="Search Favorites"></div>';
        const search = document.querySelector("input");
        search.value = "cats";
        gifBackground.lifecycle.setView("saved-category", "cats");
        gifBackground.lifecycle.process();
        const reopened = gifBackground.lifecycle.state();
        pending.resolve({ groups: [[pending.entries[1], pending.entries[0]]], skipped: 2 });
        await scanPromise;
        return {
            closed,
            reopened,
            completed: gifBackground.lifecycle.state(),
            search: search.value,
            notifications: scanHarness.notifications,
            toasts: scanHarness.toasts,
            errors: scanHarness.errors.length
        };
    });
    assert.equal(result.closed.aborted, false);
    assert.equal(result.closed.running, true);
    assert.equal(result.closed.progress, "Scanned 1/2 GIFs");
    assert.equal(result.reopened.running, true);
    assert.equal(result.reopened.progress, result.closed.progress);
    assert.equal(result.completed.running, false);
    assert.equal(result.completed.progress, "");
    assert.equal(result.completed.selectedCategory, "saved-category");
    assert.equal(result.completed.categoryQuery, "cats");
    assert.equal(result.search, "cats");
    assert.deepEqual(result.completed.groups[0].map(item => [item.rawKey, item.duplicateRole]), [["newer", "Keep"], ["older", "Duplicate"]]);
    assert.equal(result.notifications.length, 1);
    assert.equal(result.notifications[0].title, "GIF scan complete");
    assert.match(result.notifications[0].body, /1 duplicate GIF/);
    assert.match(result.notifications[0].body, /2 GIFs/);
    assert.equal(result.toasts.length, 1);
    assert.match(result.toasts[0].text, /background/);
    assert.equal(result.errors, 0);
});

test("results completed with the picker closed survive later cleanup passes", async context => {
    const page = await scanPage(context);
    const result = await page.evaluate(async () => {
        const { entries, resolve } = scanHarness.pending;
        gifBackground.lifecycle.process();
        resolve({ groups: [[entries[1], entries[0]]], skipped: 0 });
        await scanPromise;
        gifBackground.lifecycle.process();
        gifBackground.lifecycle.process();
        const closed = gifBackground.lifecycle.state();
        document.body.innerHTML = '<div class="favoritesHeader"><input type="search" aria-label="Search Favorites"></div>';
        gifBackground.lifecycle.process();
        return { closed, reopened: gifBackground.lifecycle.state(), notifications: scanHarness.notifications };
    });
    assert.equal(result.closed.groups.length, 1);
    assert.equal(result.closed.selectedCategory, null);
    assert.deepEqual(result.reopened.groups, result.closed.groups);
    assert.equal(result.notifications.length, 1);
});

for (const action of ["cancel", "disable", "stop"]) {
    test(`${action} aborts a background scan without publishing results`, async context => {
        const page = await scanPage(context);
        const result = await page.evaluate(async action => {
            const { signal } = scanHarness.pending;
            if (action === "cancel") await gifBackground.lifecycle.start();
            else if (action === "disable") gifBackground.setGifCategoryFeature("duplicateFinder", false);
            else gifBackground.default.stop();
            await scanPromise;
            return {
                aborted: signal.aborted,
                state: gifBackground.lifecycle.state(),
                notifications: scanHarness.notifications,
                errors: scanHarness.errors.length
            };
        }, action);
        assert.equal(result.aborted, true);
        assert.equal(result.state.running, false);
        assert.equal(result.state.progress, "");
        assert.deepEqual(result.state.groups, []);
        assert.deepEqual(result.notifications, []);
        assert.equal(result.errors, 0);
    });
}

test("favorites changed during a background scan cannot publish stale matches", async context => {
    const page = await scanPage(context);
    const result = await page.evaluate(async () => {
        const { entries, resolve } = scanHarness.pending;
        delete scanHarness.gifs.older;
        resolve({ groups: [[entries[1], entries[0]]], skipped: 0 });
        await scanPromise;
        return { state: gifBackground.lifecycle.state(), notifications: scanHarness.notifications };
    });
    assert.equal(result.state.running, false);
    assert.deepEqual(result.state.groups, []);
    assert.equal(result.notifications.length, 1);
    assert.equal(result.notifications[0].title, "GIF scan stopped");
    assert.match(result.notifications[0].body, /Favorites changed/);
});
