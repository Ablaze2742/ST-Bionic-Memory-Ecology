# Persistent recall cards

[中文](recall-cards.md) · **English**

A recall card is a UI element attached to a chat message, showing "which memories were recalled when this message was generated". It is both a user-visible transparency feature and the storage carrier that reroll reuses.

Implementation: `ui/recall-message-ui.js`, `ui/recall-message-ui-controller.js`, `retrieval/recall-persistence.js`.

## What it does

Each time recall happens before generation, the recall result (selected nodes, injected text, input fingerprint) is persisted and bound to the corresponding user floor, stored in that message's `message.extra.bme_recall`. The card renders this record next to the message, where the user can see, expand, and edit it.

The "Memory Recall" page in the card reads only `message.extra.bme_recall`; the "Plot Planning" page reads only `message.extra.st_bme_plot`, which includes the snapshot of memory injection actually received by the ENA planning stage. The two kinds of content share the same per-floor card, but not the render pane.

## Why persist

Two purposes:

1. **Transparency**: users can see what the memory system "remembered" each turn.
2. **Reroll reuse**: when an assistant floor is rerolled, if the user floor above is unchanged, before-combine deterministically replays the recall block from the parent user floor's `message.extra.bme_recall` and skips new retrieval. See the reroll invariant in [`../architecture/control-plane.md`](../architecture/control-plane.en.md) and persistent reuse in [`../algorithms/retrieval.md`](../algorithms/retrieval.en.md).

## Storage boundary

A recall card is **an editable recall store per user floor**, not a permanent world-book entry. What reroll reuse reads is the standalone recall block in `message.extra.bme_recall`; it does not write the content into a long-term worldbook, and does not destructively overwrite the user's original text.

The user's input text and the recall injection block are always two separate things: the user floor's `mes` retains the original input; the recall content is injected into the prompt as a separate block. When a user edits a recall card, it only changes that floor's recall artifact, which is not the same as rewriting what the user said.

If the panel graph is currently visible, a recall record also drives a brief node highlight so the user can see which memory nodes this round's recall touched. This highlight exists only in the rendering layer; the persistent storage boundary is still `message.extra.bme_recall` on the message.

## Controller encapsulation

`ui/recall-message-ui-controller.js` is a factory that encapsulates all the state needed for card mounting/refreshing (timers, MutationObserver, session, diagnostics Map). It is a product of the "VM test tax" refactor — this stateful UI logic was extracted from `index.js`, and the state no longer leaks into module-level globals.

## Limitations

> If a third-party theme removes the standard message DOM or floor-index attributes, the card may skip mounting. This is a known limitation — the card depends on the host's message DOM structure and floor index.

A MutationObserver is used to re-mount the card when the message DOM changes, with throttling to avoid firing too often.
