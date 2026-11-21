/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { Devs, IS_MAC } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { IconComponent } from "@utils/types";
import { Channel, Message } from "@vencord/discord-types";
import { findComponentByCodeLazy } from "@webpack";
import { ChannelStore, FluxDispatcher, React, UserStore } from "@webpack/common";
import { KeyboardEvent } from "react";

const logger = new Logger("TypingToggle");

// Discord's tooltip that has a title with muted text under it
const RichTooltip = findComponentByCodeLazy("titleLineClamp:", "richTooltipPadding:");

const ALT = IS_MAC ? "⌥" : "Alt+";
const SHIFT = IS_MAC ? "⇧" : "Shift+";
const RETURN = IS_MAC ? "⏎" : "Enter";
const SEPARATOR = IS_MAC ? ", " : <br />;

// What TypingStore remembers about your own typing, to decide when the next typing status is due
interface TypingState {
    channelId: string;
    timeout: number | null;
    prevSend: number;
}

// A typing status lasts 10 seconds, so this leaves some room for a late timer or a slow request
const SEND_INTERVAL = 8_000;

// The channels with the toggle on, and the interval that keeps each of them typing
const channels = new Map<string, ReturnType<typeof setInterval>>();

// TypingStore only has one state, which covers a single channel and resets when you type in another one.
// Toggled channels each get their own, kept here while a different one is selected.
// All other channels keep sharing the one under undefined
const states = new Map<string | undefined, TypingState | null>();
let selected: string | undefined;

// The buttons on screen, which have to hear about a toggle that changes without being clicked
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

function sendTyping(channelId: string) {
    if (!ChannelStore.getChannel(channelId)) return stopTyping(channelId);

    FluxDispatcher.dispatch({ type: "TYPING_START_LOCAL", channelId, force: true });
}

function startTyping(channelId: string) {
    clearInterval(channels.get(channelId));
    channels.set(channelId, setInterval(() => sendTyping(channelId), SEND_INTERVAL));
    listeners.forEach(listener => listener());
    sendTyping(channelId);
}

function stopTyping(channelId: string) {
    clearInterval(channels.get(channelId));
    channels.delete(channelId);
    states.delete(channelId);
    listeners.forEach(listener => listener());
}

function toggleTyping(channelId: string) {
    if (channels.has(channelId)) return stopTyping(channelId);

    // If you just started typing, Discord is still waiting to send its own typing status.
    // It wouldn't notice that one becoming unnecessary, and would wait on it forever once toggled back off
    FluxDispatcher.dispatch({ type: "TYPING_STOP_LOCAL", channelId });
    startTyping(channelId);
}

const TypingIcon: IconComponent = ({ height = 20, width = 20, className, color = "currentColor" }) => (
    <svg width={width} height={height} className={className} viewBox="0 0 24 24">
        <path
            fill={color}
            fillRule="evenodd"
            d="M4 3h16a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-9l-5 4v-4H4a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM6 10.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0ZM10.5 10.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0ZM15 10.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0Z"
        />
    </svg>
);

const TypingToggleButton: ChatBarButtonFactory = ({ channel, isAnyChat }) => {
    const enabled = React.useSyncExternalStore(subscribe, () => channels.has(channel.id));

    if (!isAnyChat) return null;

    const label = enabled ? "Stop Typing" : "Keep Typing";
    // Without the rich tooltip the button falls back to its own plain one, rather than disappearing along with it
    const rich = RichTooltip.$$vencordGetWrappedComponent() != null;

    const button = (
        <ChatBarButton
            tooltip={rich ? undefined : label}
            onClick={() => toggleTyping(channel.id)}
            buttonProps={{ "aria-label": label }}
        >
            <TypingIcon color={enabled ? "var(--status-positive)" : undefined} />
        </ChatBarButton>
    );

    if (!rich) return button;

    return (
        // It can't reach the button inside ChatBarButton to watch the mouse, so it wraps it in an element of its own
        <RichTooltip
            title={label}
            body={<>{ALT}{RETURN}{SEPARATOR}{ALT}{SHIFT}{RETURN}</>}
            asContainer
            element="div"
        >
            {button}
        </RichTooltip>
    );
};

export default definePlugin({
    name: "TypingToggle",
    description: "Adds a chat bar button that lets you toggle your typing status indefinitely",
    authors: [Devs.LoganDark],

    patches: [
        {
            find: '"TypingStore"',
            // Everything that reads TypingStore's state for your own typing first selects the one for its channel.
            // They all have to agree on which state is selected
            group: true,
            replacement: [
                // Typing in the text box and clearing it are what normally start and stop a typing status
                ...["TYPING_START_LOCAL", "TYPING_STOP_LOCAL"].map(action => ({
                    match: new RegExp(String.raw`(?<=${action}:function\((\i)\)\{)(?=.{0,150}?(\i)\.channelId[!=]==)`),
                    replace: "if($self.ignoreTyping($1))return!1;$2=$self.selectState($1,$2);"
                })),
                {
                    match: /(?<=MESSAGE_CREATE:function\((\i)\)\{)(?=.{0,150}?(\i)\.channelId!==)/,
                    replace: "$2=$self.selectState($1,$2);"
                },
                {
                    // The timer that ends up sending the typing status
                    match: /(?<=setTimeout\(\(\)=>\{)(?=.{0,30}?(\i)\.channelId!==(\i))/,
                    replace: "$1=$self.selectState({channelId:$2},$1);"
                }
            ]
        },
        {
            find: ".selectPreviousCommandOption(",
            // The key handlers of both kinds of text box, ahead of everything they do with the key themselves
            replacement: [
                {
                    // The plain one, used with the legacy chat input setting
                    match: /(?<=handleKeyDown=(\i)=>\{)/,
                    replace: "$self.toggleOnEnter($1,this.props.channel);"
                },
                {
                    // The rich one
                    match: /(?<=channel:(\i),disableEnterToSubmit:.{0,200}?handleKeyDown:\i\.useCallback\((\i)=>\{)/,
                    replace: "$self.toggleOnEnter($2,$1);"
                }
            ]
        },
        {
            find: "handleInputFocus=",
            replacement: {
                // A key pressed outside the text box only moves focus into it, so the text box never sees that key go down.
                // This is where it's told to take focus, and it's handed the key press when one was the reason
                match: /(?<=handleInputFocus=(\i)=>\{)/,
                replace: "$self.toggleOnEnter($1?.event,this.props.channel);"
            }
        }
    ],

    flux: {
        // Sending a message ends your typing status for everyone else, so it has to be sent again right away
        MESSAGE_CREATE({ channelId, message, optimistic }: { channelId: string; message: Message; optimistic: boolean; }) {
            if (optimistic || !channels.has(channelId)) return;
            if (message.author?.id !== UserStore.getCurrentUser()?.id) return;

            startTyping(channelId);
        }
    },

    stop() {
        channels.forEach((_, channelId) => stopTyping(channelId));
    },

    // Toggled channels only react to the typing statuses sent from here, not to what happens in the text box
    ignoreTyping({ channelId, force }: { channelId: string; force?: boolean; }) {
        return channels.has(channelId) && !force;
    },

    selectState({ channelId, force }: { channelId: string; force?: boolean; }, state: TypingState | null) {
        if (selected === undefined || channels.has(selected)) states.set(selected, state);
        selected = channels.has(channelId) ? channelId : undefined;

        // TypingStore won't send again within 8 seconds of the last typing status, and otherwise waits 1.5 seconds
        // first unless the last one was long ago. Claiming that it was gets ours past both, whenever they're sent
        if (force) return { channelId, timeout: null, prevSend: 0 };

        return states.get(selected);
    },

    // Alt+Enter goes on to send the message like Enter does, so the toggle changes just before that.
    // Turned off, it won't type again once the message lands. Turned on, it will, for the messages to follow.
    // Alt+Shift+Enter doesn't send anything, so it only toggles
    toggleOnEnter(event: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "repeat"> | undefined, channel: Channel) {
        if (event?.key !== "Enter" || !event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;

        try {
            toggleTyping(channel.id);
        } catch (e) {
            logger.error("Failed to toggle typing from the text box", e);
        }
    },

    chatBarButton: {
        icon: TypingIcon,
        render: TypingToggleButton
    }
});
