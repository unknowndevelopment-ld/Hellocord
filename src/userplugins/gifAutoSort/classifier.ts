/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Gif } from "@equicordplugins/gifCollections/types";

export interface ClassifyConfig {
    strong: string[];
    weak: string[];
    exclude: string[];
    irl: string[];
    minScore: number;
    requireIrl: boolean;
}

export interface Verdict {
    gif: Gif;
    slug: string;
    score: number;
    strong: string[];
    weak: string[];
    excluded: string[];
    irl: string[];
    matched: boolean;
}

const STOPWORDS = new Set([
    "gif", "gifs", "tenor", "media", "giphy", "klipy", "cdn", "discordapp", "attachments",
    "proxy", "images", "ext", "webp", "mp4", "public", "https", "http", "www", "com"
]);

export function tokenize(url: string): { tokens: Set<string>; phrase: string; } {
    let pathname: string;
    try {
        pathname = new URL(url).pathname;
    } catch {
        return { tokens: new Set(), phrase: "" };
    }

    let decoded = pathname.toLowerCase();
    try {
        decoded = decodeURIComponent(decoded);
    } catch {
        // malformed percent-encoding, fall through with the raw path
    }

    const phrase = decoded.replace(/[^a-z0-9]+/g, " ").trim();
    const tokens = new Set(
        phrase
            .split(" ")
            .filter(token => token.length > 2 && !STOPWORDS.has(token))
            .filter(token => !/^[0-9]+$/.test(token) && !/^[a-f0-9]{8,}$/.test(token))
    );

    return { tokens, phrase };
}

function hits(term: string, tokens: Set<string>, phrase: string): boolean {
    const needle = term.trim().toLowerCase();
    if (!needle) return false;
    if (needle.includes(" ")) return phrase.includes(needle);
    return tokens.has(needle) || phrase.includes(needle);
}

export function parseTerms(input: string): string[] {
    return input
        .split(/[\n,]/)
        .map(term => term.trim().toLowerCase())
        .filter(Boolean);
}

export function classify(gif: Gif, config: ClassifyConfig): Verdict {
    const tokens = new Set<string>();
    const phrases: string[] = [];

    for (const url of [gif.src, gif.url]) {
        if (!url) continue;
        const parsed = tokenize(url);
        parsed.tokens.forEach(token => tokens.add(token));
        if (parsed.phrase) phrases.push(parsed.phrase);
    }

    const phrase = phrases.join(" ");
    const slug = phrases[0] ?? "";

    const strong = config.strong.filter(term => hits(term, tokens, phrase));
    const weak = config.weak.filter(term => hits(term, tokens, phrase));
    const excluded = config.exclude.filter(term => hits(term, tokens, phrase));
    const irl = config.irl.filter(term => hits(term, tokens, phrase));

    const score = strong.length * 3 + weak.length - excluded.length * 2;
    const matched = score >= config.minScore && (!config.requireIrl || irl.length > 0);

    return { gif, slug, score, strong, weak, excluded, irl, matched };
}
