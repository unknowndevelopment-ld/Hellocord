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
import { pathToFileURL } from "node:url";

import { build } from "esbuild";

const temporaryDirectory = await mkdtemp(join(tmpdir(), "equicord-gif-duplicates-"));
after(() => rm(temporaryDirectory, { recursive: true, force: true }));
const output = join(temporaryDirectory, "duplicates.mjs");
await build({
    stdin: {
        contents: await readFile(new URL("../../src/equicordplugins/favoriteGifCategories/duplicates.ts", import.meta.url), "utf8"),
        loader: "ts",
        sourcefile: "duplicates.ts"
    },
    tsconfigRaw: {},
    outfile: output,
    bundle: true,
    format: "esm",
    platform: "node",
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
const { fingerprintsMatch, findDuplicateGroups } = await import(pathToFileURL(output).href);

function pixels(width = 64, height = width, offset = 0) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const index = (y * width + x) * 4;
            const value = 40 + ((Math.floor(x * 8 / width) + Math.floor(y * 8 / height)) % 2) * 120 + offset;
            data.set([value, value + 15, value + 30, 255], index);
        }
    }
    return data;
}

function fingerprint(frames = [pixels()], aspectRatio = 1, duration = 1000) {
    return { aspectRatio, duration, frames };
}

function media(patches = [pixels()], width = 64, height = width) {
    return { width, height, patches };
}

function mockMedia(context, fixtures) {
    const definitions = Object.entries(fixtures);
    const requests = [];
    const closed = { frames: 0, decoders: 0 };
    context.mock.method(globalThis, "fetch", async (url, options) => {
        options?.signal?.throwIfAborted();
        const index = definitions.findIndex(([source]) => source === String(url));
        requests.push(String(url));
        assert.notEqual(index, -1, `Unexpected request for ${url}`);
        if (definitions[index][1] === null) throw new TypeError("Media could not be loaded");
        return new Response(new Uint8Array([index]), { headers: { "content-type": "image/gif" } });
    });
    const globals = {
        ImageDecoder: class {
            constructor({ data }) {
                const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
                this.fixture = definitions[bytes[0]][1];
                this.tracks = {
                    ready: Promise.resolve(),
                    selectedTrack: { frameCount: this.fixture.patches.length, animated: this.fixture.patches.length > 1 }
                };
                this.completed = Promise.resolve();
            }
            static async isTypeSupported() { return true; }
            async decode({ frameIndex = 0 } = {}) {
                const { width, height, patches } = this.fixture;
                assert.ok(frameIndex < patches.length);
                const frameDuration = 1_000_000 / patches.length;
                return { image: {
                    displayWidth: width,
                    displayHeight: height,
                    timestamp: frameIndex * frameDuration,
                    duration: frameDuration,
                    pixels: patches[frameIndex],
                    close() { closed.frames++; }
                } };
            }
            close() { closed.decoders++; }
        },
        OffscreenCanvas: class {
            constructor(width, height) {
                this.width = width;
                this.height = height;
            }
            getContext() {
                let source;
                const canvas = this;
                return {
                    fillStyle: "white",
                    fillRect() {},
                    clearRect() { source = undefined; },
                    drawImage(image) { source = image; },
                    getImageData() {
                        assert.ok(source);
                        const data = new Uint8ClampedArray(canvas.width * canvas.height * 4);
                        for (let y = 0; y < canvas.height; y++) {
                            for (let x = 0; x < canvas.width; x++) {
                                const from = (Math.floor(y * source.displayHeight / canvas.height) * source.displayWidth
                                    + Math.floor(x * source.displayWidth / canvas.width)) * 4;
                                const to = (y * canvas.width + x) * 4;
                                for (let channel = 0; channel < 4; channel++) data[to + channel] = source.pixels[from + channel];
                            }
                        }
                        return { data, width: canvas.width, height: canvas.height };
                    }
                };
            }
        }
    };
    for (const [key, value] of Object.entries(globals)) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        context.after(() => {
            if (previous) Object.defineProperty(globalThis, key, previous);
            else delete globalThis[key];
        });
    }
    return { requests, closed };
}

test("pixel matching accepts small compression and dimension differences", () => {
    assert.ok(fingerprintsMatch(fingerprint(), fingerprint()));
    assert.ok(fingerprintsMatch(fingerprint(), fingerprint([pixels(64, 64, 4)], 1.01, 1050)));
});

test("pixel matching distinguishes colors even with similar overall brightness", () => {
    const red = pixels();
    const blue = pixels();
    for (let index = 0; index < red.length; index += 4) {
        red.set([170, 80, 40, 255], index);
        blue.set([40, 80, 170, 255], index);
    }
    assert.equal(fingerprintsMatch(fingerprint([red]), fingerprint([blue])), false);
});

test("a changed caption cannot hide inside a low average pixel difference", () => {
    const caption = pixels();
    for (let y = 50; y < 58; y++) {
        for (let x = 20; x < 36; x++) caption.set([255, 255, 255, 255], (y * 64 + x) * 4);
    }
    assert.equal(fingerprintsMatch(fingerprint(), fingerprint([caption])), false);
});

test("matching the first frame does not match different animation endings", () => {
    const frames = Array.from({ length: 8 }, () => pixels());
    const changed = [...frames];
    changed[7] = pixels(64, 64, 50);
    assert.equal(fingerprintsMatch(fingerprint(frames), fingerprint(changed)), false);
});

test("different durations and aspect ratios do not match", () => {
    assert.equal(fingerprintsMatch(fingerprint(), fingerprint([pixels()], 1, 1400)), false);
    assert.equal(fingerprintsMatch(fingerprint(), fingerprint([pixels()], 1.2)), false);
});

test("transparent and opaque white pixels remain different", async context => {
    const transparent = pixels();
    const opaque = pixels();
    for (let index = 0; index < transparent.length; index += 4) {
        transparent.set([255, 255, 255, 0], index);
        opaque.set([255, 255, 255, 255], index);
    }
    assert.equal(fingerprintsMatch(fingerprint([transparent]), fingerprint([opaque])), false);
    const a = "https://media.tenor.com/transparent/clip.gif";
    const b = "https://media.tenor.com/opaque/clip.gif";
    mockMedia(context, { [a]: media([transparent]), [b]: media([opaque]) });
    const { groups } = await findDuplicateGroups([{ src: a, order: 1 }, { src: b, order: 2 }], new AbortController().signal, () => {});
    assert.deepEqual(groups, []);
});

test("different URLs with resized and lightly recompressed pixels group newest first", async context => {
    const a = "https://media.tenor.com/first/clip.gif";
    const b = "https://media.tenor.com/second/clip.gif";
    const c = "https://media.tenor.com/unrelated/clip.gif";
    const { closed } = mockMedia(context, {
        [a]: media([pixels()]),
        [b]: media([pixels(128, 128, 3)], 128),
        [c]: media([pixels(64, 64, 60)])
    });
    const progress = [];
    const entries = [{ src: a, order: 1 }, { src: c, order: 2 }, { src: b, order: 3 }];
    const { groups, skipped } = await findDuplicateGroups(entries, new AbortController().signal, (done, total) => progress.push([done, total]));
    assert.deepEqual(groups, [[entries[2], entries[0]]]);
    assert.equal(skipped, 0);
    assert.deepEqual(progress.at(-1), [3, 3]);
    assert.equal(closed.decoders, 3);
    assert.ok(closed.frames >= 3);
});

test("grouping rejects animations sharing the opening frame but changing later", async context => {
    const a = "https://media.tenor.com/animation-a/clip.gif";
    const b = "https://media.tenor.com/animation-b/clip.gif";
    const frames = Array.from({ length: 8 }, () => pixels());
    const changed = [...frames];
    changed[7] = pixels(64, 64, 60);
    mockMedia(context, { [a]: media(frames), [b]: media(changed) });
    const { groups } = await findDuplicateGroups([{ src: a, order: 1 }, { src: b, order: 2 }], new AbortController().signal, () => {});
    assert.deepEqual(groups, []);
});

test("exact media sources still group when decoding fails without conflating query variants", async context => {
    const source = "https://media.tenor.com/failure/clip.gif?variant=one";
    const proxy = "https://images-ext-1.discordapp.net/external/hash/https/media.tenor.com/failure/clip.gif?variant=one";
    const other = "https://media.tenor.com/failure/clip.gif?variant=two";
    mockMedia(context, { [source]: null, [other]: null });
    const entries = [{ src: source, order: 1 }, { src: proxy, order: 2 }, { src: other, order: 3 }];
    const { groups, skipped } = await findDuplicateGroups(entries, new AbortController().signal, () => {});
    assert.deepEqual(groups, [[entries[1], entries[0]]]);
    assert.ok(skipped > 0);
});

test("pixel similarity does not chain unrelated endpoints into one duplicate group", async context => {
    const sources = ["anchor", "middle", "endpoint"].map(id => `https://media.tenor.com/${id}/clip.gif`);
    mockMedia(context, Object.fromEntries(sources.map((source, index) => [source, media([pixels(64, 64, index * 5)])])));
    const entries = sources.map((src, index) => ({ src, order: 3 - index }));
    const { groups } = await findDuplicateGroups([entries[2], entries[0], entries[1]], new AbortController().signal, () => {});
    assert.deepEqual(groups, [[entries[0], entries[1]]]);
});

test("an already cancelled scan starts no media requests", async context => {
    const controller = new AbortController();
    controller.abort();
    const fetch = context.mock.method(globalThis, "fetch", () => assert.fail("Cancelled scan fetched media"));
    await assert.rejects(findDuplicateGroups([{ src: "https://media.tenor.com/cancelled/clip.gif", order: 1 }], controller.signal, () => {}), { name: "AbortError" });
    assert.equal(fetch.mock.callCount(), 0);
});

test("cancelling an active scan aborts pending media requests", async context => {
    const controller = new AbortController();
    let started;
    const requestStarted = new Promise(resolve => { started = resolve; });
    context.mock.method(globalThis, "fetch", (url, { signal }) => {
        started();
        return new Promise((resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
    });
    const scan = findDuplicateGroups([{ src: "https://media.tenor.com/pending/clip.gif", order: 1 }], controller.signal, () => {});
    const rejected = assert.rejects(scan, { name: "AbortError" });
    await requestStarted;
    controller.abort();
    await rejected;
});
