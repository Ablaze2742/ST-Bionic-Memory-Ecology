# Hiding old floors and render limits

[中文](hide-and-render.md) · **English**

To control the prompt cost of very long chats, ST-BME can hide old floors and limit chat-area rendering. This document describes these two mechanisms and their key interaction with history safety.

Implementation: `ui/hide-engine.js`, `ui/message-render-limit.js`.

## Hiding old floors

Hides distant floors from the model (they don't enter the prompt), relying on the memory graph to provide long-term context in their place. This is one of ST-BME's core values: replacing raw history with structured memory.

Hiding is handled by `ui/hide-engine.js`. Hidden floors remain in the chat; they are simply not sent to the model.

## Render limit

`ui/message-render-limit.js` limits the number of messages actually rendered in the chat area (`getMessageRenderLimitSettings` / `applyMessageRenderLimit`). This is a performance optimization — only the latest N messages are kept in the DOM.

## Key interaction: render slice ≠ history deletion

This is the most important point. The render limit makes `context.chat` look "shorter", but that is only a render slice, not history actually being deleted.

> ST-BME must distinguish a "render slice" from a "history deletion". Mistaking a render slice for shortened history triggers destructive history recovery and wrongly clears the runtime graph.

`getRenderLimitedHistoryRecoveryGuard` (in `ui/message-render-limit.js`) provides this protection: when it detects that the current chat may only be a render slice, it pauses destructive recovery. See [`history-safety.md`](history-safety.en.md) for details.

## Limitations

- Hiding old floors, render limits, and summary folding can reduce cost, but cannot eliminate all overhead — very long chats still have a cost.
- If the model still sees too much content after old floors are hidden, check whether the hide settings and render limit are taking effect.
