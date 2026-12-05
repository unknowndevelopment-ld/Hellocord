/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

import { build } from "esbuild";

const sources = {
    restart: "src/utils/promptToRestart.tsx",
    components: "src/components/settings/tabs/updater/Components.tsx",
    dispatch: "src/components/settings/tabs/updater/runWithDispatch.tsx"
};
const mocks = `
    const harness = globalThis.harness = { alerts: [], errors: [], events: [], states: [], hook: 0, relaunches: 0, reloads: 0 };
    export const ConfirmModal = new Proxy(function () {}, { get() { throw new TypeError("Reflect.get called on non-object"); } });
    export const React = globalThis.React = {
        Fragment: "Fragment",
        createElement(type, props, ...children) {
            if (type === ConfirmModal) void type.displayName;
            return { type, props: { ...props, children } };
        }
    };
    export const openModal = callback => callback({});
    export const Alerts = { show(props) { harness.events.push("alert"); harness.alerts.push(props); } };
    export const Parser = { parse: text => text };
    export const Button = "Button", Card = "Card", ErrorCard = "ErrorCard", Flex = "Flex", Link = "Link", Paragraph = "Paragraph", Span = "Span";
    export const Margins = {};
    export const showToast = () => {};
    export function useState(initial) {
        const index = harness.hook++;
        harness.states[index] = initial;
        return [initial, value => { harness.states[index] = value; }];
    }
    export const changes = [{ hash: "newcommit", author: "Tester", message: "Fix updater dialogs" }];
    export const updateError = null;
    export const checkForUpdates = async () => true;
    export function update() {
        harness.events.push("apply-start");
        return new Promise((resolve, reject) => {
            harness.finishUpdate = value => { harness.events.push("apply-finish"); resolve(value); };
            harness.failUpdate = reject;
        });
    }
    export const UpdateLogger = { error: error => harness.errors.push(error) };
    export const relaunch = () => { harness.relaunches++; };
    globalThis.location = { reload: () => { harness.reloads++; } };
`;
const bundle = await build({
    stdin: {
        contents: 'export { promptToRestart } from "restart"; export { Updatable } from "components"; export { runWithDispatch } from "dispatch";',
        loader: "tsx"
    },
    tsconfigRaw: {},
    bundle: true,
    write: false,
    format: "iife",
    globalName: "dialogs",
    plugins: [{
        name: "discord-environment",
        setup(builder) {
            builder.onResolve({ filter: /.*/ }, args => ({
                path: args.path === "@utils/promptToRestart" ? "restart"
                    : args.path === "./runWithDispatch" ? "dispatch"
                        : Object.hasOwn(sources, args.path) ? args.path : "environment",
                namespace: "test"
            }));
            builder.onLoad({ filter: /.*/, namespace: "test" }, async args => ({
                contents: args.path === "environment" ? mocks : await readFile(new URL(`../../${sources[args.path]}`, import.meta.url), "utf8"),
                loader: "tsx"
            }));
        }
    }]
});

function environment() {
    const context = createContext({});
    runInContext(bundle.outputFiles[0].text, context);
    return context;
}

function buttons(node) {
    if (!node || typeof node !== "object") return [];
    if (node.type === "Button") return [node];
    return (node.props?.children ?? []).flat(Infinity).flatMap(buttons);
}

function text(node) {
    if (typeof node === "string") return node;
    if (Array.isArray(node)) return node.map(text).join("");
    return node && typeof node === "object" ? text(node.props?.children) : "";
}

test("Update Now finishes applying before showing a safe restart prompt", async () => {
    const { dialogs, harness } = environment();
    const tree = dialogs.Updatable({ repo: "https://github.com/test/repo", repoPending: false });
    const update = buttons(tree).find(button => text(button) === "Update Now");
    assert.ok(update);
    const clicked = update.props.onClick();
    assert.equal(harness.states[2], true);
    assert.equal(harness.alerts.length, 0);
    harness.finishUpdate(true);
    await clicked;
    assert.deepEqual(Array.from(harness.events), ["apply-start", "apply-finish", "alert"]);
    assert.equal(harness.states[2], false);
    assert.equal(harness.alerts.length, 1);
    assert.equal(harness.errors.length, 0);
    const [alert] = harness.alerts;
    assert.equal(alert.title, "Update Success!");
    assert.equal(alert.confirmText, "Restart");
    assert.equal(alert.cancelText, "Not now!");
    assert.match(text(alert.body), /Successfully updated/);
    assert.equal(harness.relaunches, 0);
    alert.onConfirm();
    assert.equal(harness.relaunches, 1);
});

test("postponing a restart keeps Discord running and custom prompt content intact", () => {
    const { dialogs, harness } = environment();
    dialogs.promptToRestart("relaunch", {
        title: "Custom restart", subtitle: "Apply this change.", confirmText: "Go", cancelText: "Later", children: "Extra details."
    });
    const [alert] = harness.alerts;
    assert.equal(alert.title, "Custom restart");
    assert.equal(alert.cancelText, "Later");
    assert.equal(text(alert.body), "Apply this change.Extra details.");
    alert.onCancel?.();
    assert.equal(harness.relaunches, 0);
    assert.equal(harness.reloads, 0);
});

test("reload prompts reload only after confirmation", () => {
    const { dialogs, harness } = environment();
    dialogs.promptToRestart("reload");
    const [alert] = harness.alerts;
    assert.equal(alert.title, "Restart Required");
    assert.equal(harness.reloads, 0);
    alert.onConfirm();
    assert.equal(harness.reloads, 1);
    assert.equal(harness.relaunches, 0);
});

test("a failed update clears the busy state and shows one safe error alert", async () => {
    const { dialogs, harness } = environment();
    const tree = dialogs.Updatable({ repo: "https://github.com/test/repo", repoPending: false });
    const update = buttons(tree).find(button => text(button) === "Update Now");
    const clicked = update.props.onClick();
    assert.equal(harness.states[2], true);
    harness.failUpdate({ code: "ENOENT", cmd: "git fetch", path: "git" });
    await clicked;
    assert.equal(harness.states[2], false);
    assert.equal(harness.alerts.length, 1);
    assert.equal(harness.alerts[0].title, "Update failed");
    assert.match(text(harness.alerts[0].body), /Command `git` not found/);
    assert.equal(harness.errors.length, 1);
    assert.equal(harness.relaunches, 0);
});
