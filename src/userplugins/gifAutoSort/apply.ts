/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";
import { settings } from "@equicordplugins/gifCollections/settings";
import type { Collection, Gif } from "@equicordplugins/gifCollections/types";
import { DATA_COLLECTION_NAME, getCollections, refreshCacheCollection } from "@equicordplugins/gifCollections/utils/collectionManager";
import { getFormat } from "@equicordplugins/gifCollections/utils/getFormat";

import { classify, ClassifyConfig, Verdict } from "./classifier";

const UNDO_KEY = "GifAutoSort_undo";

export interface ScanEntry {
    verdict: Verdict;
    from: string;
}

export interface PlannedMove {
    gif: Gif;
    from: string;
}

interface UndoRecord {
    createdAt: number;
    category: string;
    moves: { gifId: string; from: string; }[];
}

export interface ScanResult {
    entries: ScanEntry[];
    scanned: number;
    nearMisses: Verdict[];
}

function ensureCollection(collections: Collection[], name: string): Collection {
    const existing = collections.find(collection => collection.name === name);
    if (existing) return existing;

    const empty = settings.store.defaultEmptyCollectionImage;
    const created: Collection = {
        name,
        src: empty,
        format: getFormat(empty),
        type: "Category",
        gifs: [],
        createdAt: Date.now(),
        lastUpdated: Date.now(),
    };
    collections.push(created);
    return created;
}

function refreshCover(collection: Collection) {
    const latest = collection.gifs.length
        ? collection.gifs[collection.gifs.length - 1].src
        : settings.store.defaultEmptyCollectionImage;
    collection.src = latest;
    collection.format = getFormat(latest);
    collection.lastUpdated = Date.now();
}

function relocate(collections: Collection[], destinations: Map<string, string>): number {
    const taken: { gif: Gif; to: string; }[] = [];

    for (const collection of collections) {
        const kept: Gif[] = [];
        for (const gif of collection.gifs) {
            const to = destinations.get(gif.id);
            if (to !== undefined && to !== collection.name) taken.push({ gif, to });
            else kept.push(gif);
        }

        if (kept.length !== collection.gifs.length) {
            collection.gifs = kept;
            refreshCover(collection);
        }
    }

    const touched = new Set<Collection>();
    for (const { gif, to } of taken) {
        const target = ensureCollection(collections, to);
        target.gifs.push({ ...gif, addedAt: Date.now() });
        touched.add(target);
    }

    for (const collection of touched) refreshCover(collection);

    return taken.length;
}

export async function scanCollections(category: string, config: ClassifyConfig): Promise<ScanResult> {
    const collections = await getCollections();
    const skip = `${settings.store.collectionPrefix}${category}`;

    const entries: ScanEntry[] = [];
    const nearMisses: Verdict[] = [];
    let scanned = 0;

    for (const collection of collections) {
        if (collection.name === skip) continue;
        for (const gif of collection.gifs) {
            scanned++;
            const verdict = classify(gif, config);
            if (verdict.matched) entries.push({ verdict, from: collection.name });
            else if (verdict.score > 0) nearMisses.push(verdict);
        }
    }

    entries.sort((a, b) => b.verdict.score - a.verdict.score);
    nearMisses.sort((a, b) => b.score - a.score);

    return { entries, scanned, nearMisses: nearMisses.slice(0, 8) };
}

export async function applyMoves(moves: PlannedMove[], category: string): Promise<number> {
    if (!moves.length) return 0;

    const collections = await getCollections();
    const fullName = `${settings.store.collectionPrefix}${category}`;
    const destinations = new Map(moves.map(move => [move.gif.id, fullName] as const));

    const moved = relocate(collections, destinations);
    if (!moved) return 0;

    const record: UndoRecord = {
        createdAt: Date.now(),
        category: fullName,
        moves: moves.map(move => ({ gifId: move.gif.id, from: move.from })),
    };

    await DataStore.set(DATA_COLLECTION_NAME, collections);
    await DataStore.set(UNDO_KEY, record);
    await refreshCacheCollection();

    return moved;
}

export async function hasUndo(): Promise<boolean> {
    return (await DataStore.get<UndoRecord>(UNDO_KEY)) != null;
}

export async function undoLastMove(): Promise<number> {
    const record = await DataStore.get<UndoRecord>(UNDO_KEY);
    if (!record) return 0;

    const collections = await getCollections();
    const destinations = new Map(record.moves.map(move => [move.gifId, move.from] as const));

    const restored = relocate(collections, destinations);
    await DataStore.del(UNDO_KEY);

    if (!restored) return 0;

    await DataStore.set(DATA_COLLECTION_NAME, collections);
    await refreshCacheCollection();

    return restored;
}
