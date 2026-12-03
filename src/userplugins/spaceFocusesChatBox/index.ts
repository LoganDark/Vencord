/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "SpaceFocusesChatBox",
    description: "Makes Space and Enter go to the chat box like any other key, instead of re-pressing the last clicked button",
    authors: [Devs.LoganDark],

    patches: [
        // The type-anywhere handler ignores Enter and Space while a button has focus, and clicked buttons keep focus.
        // Keyboard mode has its own check further down, so both keys still press buttons there
        {
            find: 'binds:["any-character"]',
            replacement: {
                match: /\["Enter"," "\]/,
                replace: "[]"
            }
        }
    ]
});
