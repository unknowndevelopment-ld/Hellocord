/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { Paragraph } from "@components/Paragraph";
import { Format } from "@equicordplugins/gifCollections/types";
import { getFormat } from "@equicordplugins/gifCollections/utils/getFormat";
import { classes } from "@utils/misc";
import type { RenderModalProps } from "@vencord/discord-types";
import { Modal, openModal, showToast, useState } from "@webpack/common";

import { applyMoves, ScanEntry } from "../apply";
import type { Verdict } from "../classifier";
import { cl } from "../utils";

export function openPreviewModal(entries: ScanEntry[], category: string, scanned: number) {
    openModal(props => (
        <PreviewModal props={props} entries={entries} category={category} scanned={scanned} />
    ));
}

export function openNearMissModal(nearMisses: Verdict[], scanned: number) {
    openModal(props => (
        <NearMissModal props={props} nearMisses={nearMisses} scanned={scanned} />
    ));
}

function Thumb({ gif }: { gif: ScanEntry["verdict"]["gif"]; }) {
    if (getFormat(gif.src) === Format.VIDEO) {
        return <video className={cl("thumb")} src={gif.src} muted loop autoPlay playsInline />;
    }
    return <img className={cl("thumb")} src={gif.src} alt="" loading="lazy" />;
}

function PreviewModal({ props, entries, category, scanned }: { props: RenderModalProps; entries: ScanEntry[]; category: string; scanned: number; }) {
    const [selected, setSelected] = useState<Set<string>>(() => new Set(entries.map(entry => entry.verdict.gif.id)));
    const [busy, setBusy] = useState(false);

    const toggle = (id: string) => {
        setSelected(previous => {
            const next = new Set(previous);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const confirm = async () => {
        const moves = entries
            .filter(entry => selected.has(entry.verdict.gif.id))
            .map(entry => ({ gif: entry.verdict.gif, from: entry.from }));

        setBusy(true);
        try {
            const moved = await applyMoves(moves, category);
            if (moved) showToast({ text: `Sorted ${moved} gifs into ${category}`, variant: "success" });
            else showToast({ text: "Nothing was moved", variant: "critical" });
            props.onClose();
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            {...props}
            size="lg"
            title={`Sort into ${category}`}
            actions={[
                { text: "Cancel", variant: "secondary", onClick: props.onClose },
                { text: `Sort ${selected.size}`, variant: "primary", onClick: confirm, disabled: busy || !selected.size }
            ]}
        >
            <Paragraph className={cl("summary")}>
                {entries.length} matches out of {scanned} gifs scanned. Untick anything that does not belong.
            </Paragraph>
            <div className={cl("toolbar")}>
                <button type="button" className={cl("link")} onClick={() => setSelected(new Set(entries.map(entry => entry.verdict.gif.id)))}>
                    Select all
                </button>
                <button type="button" className={cl("link")} onClick={() => setSelected(new Set())}>
                    Select none
                </button>
            </div>
            <ErrorBoundary>
                <div className={cl("grid")}>
                    {entries.map(({ verdict, from }) => {
                        const { id } = verdict.gif;
                        const active = selected.has(id);
                        const reason = [...verdict.strong, ...verdict.weak].join(", ");

                        return (
                            <label key={id} className={classes(cl("card"), active && cl("card-active"))}>
                                <input
                                    type="checkbox"
                                    className={cl("check")}
                                    checked={active}
                                    onChange={() => toggle(id)}
                                />
                                <Thumb gif={verdict.gif} />
                                <span className={cl("reason")} title={verdict.slug}>{reason || verdict.slug || "no terms"}</span>
                                <span className={cl("source")}>{from}</span>
                            </label>
                        );
                    })}
                </div>
            </ErrorBoundary>
        </Modal>
    );
}

function NearMissModal({ props, nearMisses, scanned }: { props: RenderModalProps; nearMisses: Verdict[]; scanned: number; }) {
    return (
        <Modal
            {...props}
            size="md"
            title="No matches"
            actions={[{ text: "Close", variant: "secondary", onClick: props.onClose }]}
        >
            <Paragraph className={cl("summary")}>
                Scanned {scanned} gifs and nothing cleared the threshold. Closest candidates and the slug each one was scored on:
            </Paragraph>
            <div className={cl("nearmisses")}>
                {nearMisses.length ? nearMisses.map(verdict => (
                    <div key={verdict.gif.id} className={cl("nearmiss")}>
                        <span className={cl("nearmiss-score")}>{verdict.score}</span>
                        <span className={cl("nearmiss-slug")}>{verdict.slug || "no slug in url"}</span>
                    </div>
                )) : <Paragraph>No slug carried any term from your lists. Most URLs store no search text at all.</Paragraph>}
            </div>
        </Modal>
    );
}
