/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { build } from "esbuild";
import gifenc from "gifenc";
import puppeteer from "puppeteer-core";

const { GIFEncoder } = gifenc;
const palette = [[0, 0, 0], [255, 255, 255], [200, 40, 30], [30, 60, 200], [30, 180, 80]];
function gif(width, frames, transparent = false) {
    const encoder = GIFEncoder();
    for (const [delay, render] of frames) {
        const indices = new Uint8Array(width * width);
        for (let y = 0; y < width; y++) {
            for (let x = 0; x < width; x++) indices[y * width + x] = render(x / width, y / width);
        }
        encoder.writeFrame(indices, width, width, { palette, delay, transparent, transparentIndex: 0, dispose: 1 });
    }
    encoder.finish();
    return encoder.bytes();
}

const checker = (x, y) => (Math.floor(x * 8) + Math.floor(y * 8)) % 2 ? 1 : 2;
const blue = () => 3;
const green = () => 4;
const red = () => 2;
const left = x => x < 0.5 ? 2 : 0;
const right = x => x >= 0.5 ? 3 : 0;
const composite = x => x < 0.5 ? 2 : 3;
const timing = [[100, checker], [300, blue], [200, green], [400, red]];
const fixtures = new Map([
    ["base.gif", gif(64, timing)],
    ["resized.gif", gif(128, timing)],
    ["retimed.gif", gif(64, [[100, checker], [100, blue], [200, blue], [200, green], [400, red]])],
    ["different.gif", gif(64, [[100, checker], [300, blue], [200, green], [400, green]])],
    ["overlay.gif", gif(64, [[500, left], [500, right]], true)],
    ["composite.gif", gif(64, [[500, left], [500, composite]], true)],
    ["transparent.gif", gif(64, [[1000, left]], true)],
    ["white.gif", gif(64, [[1000, x => x < 0.5 ? 2 : 1]])]
]);
const source = await readFile(new URL("../../src/equicordplugins/favoriteGifCategories/duplicates.ts", import.meta.url), "utf8");
const bundle = await build({
    stdin: { contents: source, loader: "ts", sourcefile: "duplicates.ts" },
    tsconfigRaw: {},
    bundle: true,
    write: false,
    format: "iife",
    globalName: "duplicateFinder",
    plugins: [{
        name: "browser-utilities",
        setup(builder) {
            builder.onResolve({ filter: /^@utils\/misc$/ }, () => ({ path: "misc", namespace: "test" }));
            builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({
                contents: "export function parseUrl(value) { try { return new URL(value); } catch { return null; } } export function sleep(milliseconds) { return new Promise(resolve => setTimeout(resolve, milliseconds)); }"
            }));
        }
    }]
});
const server = createServer((request, response) => {
    const key = request.url?.replace("/fixtures/", "");
    const fixture = fixtures.get(key);
    if (fixture) {
        response.writeHead(200, { "content-type": key.endsWith(".webm") ? "video/webm" : "image/gif" });
        response.end(fixture);
    } else if (request.url === "/duplicates.js") {
        response.writeHead(200, { "content-type": "text/javascript" });
        response.end(bundle.outputFiles[0].contents);
    } else {
        response.writeHead(200, { "content-type": "text/html" });
        response.end('<!doctype html><script src="/duplicates.js"></script>');
    }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const userDataDir = await mkdtemp(join(tmpdir(), "equicord-gif-browser-"));
let browser = null;
after(async () => {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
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
const page = await browser.newPage();
await page.setRequestInterception(true);
page.on("request", request => {
    if (request.url().startsWith(origin) || request.url().startsWith("blob:")) void request.continue();
    else void request.abort();
});
await page.goto(origin);
await page.evaluate(() => {
    const fetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (url, options) => fetch(`/fixtures/${new URL(url).pathname.split("/").at(-1)}`, options);
});

test("real Chrome exposes the image decoder in a secure loopback context", async () => {
    assert.deepEqual(await page.evaluate(() => [isSecureContext, typeof ImageDecoder]), [true, "function"]);
});

test("real decoder matches resized GIFs and equivalent variable frame timings", async () => {
    const result = await page.evaluate(async () => {
        const entries = ["base.gif", "resized.gif", "retimed.gif"].map((file, order) => ({ src: `https://media.tenor.com/test/${file}`, order }));
        const { groups, skipped } = await duplicateFinder.findDuplicateGroups(entries, new AbortController().signal, () => {});
        return { groups: groups.map(group => group.map(entry => entry.order)), skipped };
    });
    assert.deepEqual(result, { groups: [[2, 1, 0]], skipped: 0 });
});

test("real decoder rejects a GIF with matching opening frames and a different ending", async () => {
    const result = await page.evaluate(async () => duplicateFinder.findDuplicateGroups(
        ["base.gif", "different.gif"].map((file, order) => ({ src: `https://media.tenor.com/test/${file}`, order })),
        new AbortController().signal, () => {}
    ));
    assert.deepEqual(result, { groups: [], skipped: 0 });
});

test("real decoder composites transparent GIF overlays according to disposal", async () => {
    const result = await page.evaluate(async () => {
        const { groups, skipped } = await duplicateFinder.findDuplicateGroups(
            ["overlay.gif", "composite.gif"].map((file, order) => ({ src: `https://media.tenor.com/test/${file}`, order })),
            new AbortController().signal, () => {}
        );
        return { groups: groups.map(group => group.map(entry => entry.order)), skipped };
    });
    assert.deepEqual(result, { groups: [[1, 0]], skipped: 0 });
});

test("real canvas capture preserves transparency instead of flattening it to white", async () => {
    const result = await page.evaluate(async () => duplicateFinder.findDuplicateGroups(
        ["transparent.gif", "white.gif"].map((file, order) => ({ src: `https://media.tenor.com/test/${file}`, order })),
        new AbortController().signal, () => {}
    ));
    assert.deepEqual(result, { groups: [], skipped: 0 });
});
