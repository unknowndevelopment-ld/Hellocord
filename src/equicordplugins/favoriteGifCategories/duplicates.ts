/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { parseUrl, sleep } from "@utils/misc";

export interface VisualFingerprint {
    aspectRatio: number;
    duration: number;
    frames: Uint8ClampedArray[];
}

const SAMPLE_SIZE = 64;
const SAMPLE_COUNT = 8;

function mediaUrl(src: string): string {
    const proxy = src.match(/^https?:\/\/images-ext-\d+\.discordapp\.net\/external\/[^/]+\/(https?)\/(.+)$/i);
    const url = parseUrl(proxy ? `${proxy[1]}://${proxy[2]}` : src);
    if (!url || url.protocol !== "https:") throw new Error("This GIF has no supported media URL.");
    url.hash = "";
    return url.href;
}

export function fingerprintsMatch(a: VisualFingerprint, b: VisualFingerprint): boolean {
    if (Math.abs(a.aspectRatio - b.aspectRatio) / Math.max(a.aspectRatio, b.aspectRatio) > 0.02
        || (a.duration === 0) !== (b.duration === 0)
        || Math.abs(a.duration - b.duration) > Math.max(100, Math.max(a.duration, b.duration) * 0.02)
        || a.frames.length !== b.frames.length) return false;

    for (let frame = 0; frame < a.frames.length; frame++) {
        const left = a.frames[frame];
        const right = b.frames[frame];
        let error = 0;
        let changed = 0;
        for (let pixel = 0; pixel < left.length; pixel += 4) {
            const red = Math.abs(left[pixel] - right[pixel]);
            const green = Math.abs(left[pixel + 1] - right[pixel + 1]);
            const blue = Math.abs(left[pixel + 2] - right[pixel + 2]);
            const alpha = Math.abs(left[pixel + 3] - right[pixel + 3]);
            error += red + green + blue + alpha;
            if (Math.max(red, green, blue, alpha) > 24) changed++;
            if (error > SAMPLE_SIZE * SAMPLE_SIZE * 3 * 6 || changed > SAMPLE_SIZE * SAMPLE_SIZE * 0.02) return false;
        }
    }
    return true;
}

function waitForVideo(video: HTMLVideoElement, event: "loadeddata" | "seeked", signal: AbortSignal, action: () => void) {
    return new Promise<void>((resolve, reject) => {
        const cleanup = () => {
            video.removeEventListener(event, ready);
            video.removeEventListener("error", failed);
            signal.removeEventListener("abort", aborted);
        };
        const ready = () => { cleanup(); resolve(); };
        const failed = () => { cleanup(); reject(new Error("This GIF could not be decoded.")); };
        const aborted = () => { cleanup(); reject(signal.reason); };
        signal.throwIfAborted();
        video.addEventListener(event, ready, { once: true });
        video.addEventListener("error", failed, { once: true });
        signal.addEventListener("abort", aborted, { once: true });
        action();
    });
}

async function fingerprint(src: string, signal: AbortSignal): Promise<VisualFingerprint> {
    signal.throwIfAborted();
    const url = mediaUrl(src);
    const host = new URL(url).hostname;
    if (!/^(?:cdn\.discordapp\.com|media\.discordapp\.net|images-ext-[12]\.discordapp\.net|static\.klipy\.com|i\.imgur\.com)$/.test(host)
        && !/(?:^|\.)(?:tenor\.com|tenor\.co|giphy\.com)$/.test(host)) throw new Error("This GIF host does not support pixel scanning.");
    const response = await fetch(url, { signal, credentials: "omit" });
    if (!response.ok) throw new Error("This GIF could not be downloaded.");
    const blob = await response.blob();
    if (blob.size > 32 * 1024 * 1024) throw new Error("This GIF is too large to scan.");
    const data = await blob.arrayBuffer();
    signal.throwIfAborted();
    const bytes = new Uint8Array(data, 0, Math.min(16, data.byteLength));
    let type = blob.type.split(";")[0];
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) type = "image/gif";
    else if (bytes[0] === 0x52 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) type = "image/webp";
    else if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) type = "image/png";
    else if (bytes[0] === 0xff && bytes[1] === 0xd8) type = "image/jpeg";
    else if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70)
        type = bytes[8] === 0x61 && bytes[9] === 0x76 ? "image/avif" : "video/mp4";

    const canvas = new OffscreenCanvas(SAMPLE_SIZE, SAMPLE_SIZE);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Pixel scanning is unavailable.");
    const capture = (image: CanvasImageSource) => {
        context.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        return context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
    };
    const frames: Uint8ClampedArray[] = [];

    if (type.startsWith("image/")) {
        if (typeof ImageDecoder === "undefined") throw new Error("Animated image scanning is unavailable.");
        const decoder = new ImageDecoder({ data, type, preferAnimation: true });
        const abort = () => decoder.close();
        signal.addEventListener("abort", abort, { once: true });
        try {
            await decoder.tracks.ready;
            await decoder.completed;
            const track = decoder.tracks.selectedTrack;
            if (!track || !track.frameCount) throw new Error("This GIF has no readable frames.");
            const { frameCount } = track;
            const { image: last } = await decoder.decode({ frameIndex: frameCount - 1 });
            const aspectRatio = last.displayWidth / last.displayHeight;
            const duration = frameCount > 1 ? (last.timestamp + (last.duration || 100_000)) / 1000 : 0;
            try {
                if (frameCount === 1) return { aspectRatio, duration, frames: Array(SAMPLE_COUNT).fill(capture(last)) };
            } finally {
                last.close();
            }
            for (let sample = 0; sample < SAMPLE_COUNT; sample++) {
                signal.throwIfAborted();
                const time = (sample + 0.5) / SAMPLE_COUNT * duration * 1000;
                let low = 0;
                let high = frameCount - 1;
                while (low <= high) {
                    const frameIndex = (low + high) >>> 1;
                    const { image } = await decoder.decode({ frameIndex });
                    try {
                        if (image.timestamp > time) high = frameIndex - 1;
                        else if (image.timestamp + (image.duration || 100_000) <= time) low = frameIndex + 1;
                        else { frames.push(capture(image)); break; }
                    } finally {
                        image.close();
                    }
                }
                if (frames.length !== sample + 1) throw new Error("This GIF has unreadable frame timing.");
            }
            return { aspectRatio, duration, frames };
        } finally {
            signal.removeEventListener("abort", abort);
            if (!signal.aborted) decoder.close();
        }
    }

    const video = document.createElement("video");
    const objectUrl = URL.createObjectURL(new Blob([data], { type }));
    video.muted = true;
    video.preload = "auto";
    try {
        await waitForVideo(video, "loadeddata", signal, () => { video.src = objectUrl; });
        if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error("This GIF has unreadable video timing.");
        const duration = video.duration * 1000;
        for (let sample = 0; sample < SAMPLE_COUNT; sample++) {
            await waitForVideo(video, "seeked", signal, () => { video.currentTime = (sample + 0.5) / SAMPLE_COUNT * video.duration; });
            frames.push(capture(video));
        }
        return { aspectRatio: video.videoWidth / video.videoHeight, duration, frames };
    } finally {
        video.removeAttribute("src");
        video.load();
        URL.revokeObjectURL(objectUrl);
    }
}

export async function findDuplicateGroups<T extends { src: string; order: number; }>(entries: T[], signal: AbortSignal, onProgress: (completed: number, total: number) => void): Promise<{ groups: T[][]; skipped: number; }> {
    signal.throwIfAborted();
    const bySource = new Map<string, T[]>();
    for (const entry of [...entries].sort((a, b) => b.order - a.order)) {
        let source: string;
        try { source = mediaUrl(entry.src); } catch { source = entry.src; }
        const group = bySource.get(source);
        if (group) group.push(entry);
        else bySource.set(source, [entry]);
    }
    const sources = [...bySource.values()];
    const fingerprints = new Array<VisualFingerprint | undefined>(sources.length);
    let next = 0;
    let completed = 0;
    let skipped = 0;
    await Promise.all(Array.from({ length: Math.min(3, sources.length) }, async () => {
        while (next < sources.length) {
            signal.throwIfAborted();
            const index = next++;
            try {
                fingerprints[index] = await fingerprint(sources[index][0].src, AbortSignal.any([signal, AbortSignal.timeout(20_000)]));
            } catch {
                signal.throwIfAborted();
                skipped += sources[index].length;
            }
            onProgress(++completed, sources.length);
        }
    }));
    const groups: T[][] = [];
    for (let index = 0; index < sources.length; index++) {
        signal.throwIfAborted();
        const group = sources[index];
        const current = fingerprints[index];
        if (current) {
            for (let candidate = 0; candidate < index; candidate++) {
                const previous = fingerprints[candidate];
                if (!previous || !fingerprintsMatch(current, previous)) continue;
                sources[candidate].push(...group);
                group.length = 0;
                fingerprints[index] = undefined;
                break;
            }
        }
        if (index % 16 === 0) await sleep(0);
    }
    for (const group of sources) if (group.length > 1) groups.push(group.sort((a, b) => b.order - a.order));
    return { groups, skipped };
}
