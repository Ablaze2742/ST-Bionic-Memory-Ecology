# History safety: transaction rollback, render protection, Restore Lock

[中文](history-safety.md) · **English**

ST-BME's memory graph depends on a "floor → extracted" mapping. But the host chat history gets disturbed by all sorts of operations: edit, delete, swipe, reroll, rendering only the latest N messages, switching chats. This document describes the protection mechanisms that ensure these disturbances never wrongly clear or incorrectly overwrite memory.

The implementation is spread across `maintenance/chat-history.js`, `maintenance/reroll-recovery-controller.js`, the history-detection path in `index.js`, and the identity/persistence control plane described in [`../architecture/control-plane.md`](../architecture/control-plane.en.md).

## Floor pointers commit together with the graph

Automatic or manual extraction first completes nodes, edges, and synchronous maintenance on a detached copy of the current graph. The processed floor, message hashes, `extractionCount`, and batch journal are likewise written only into the pending-commit snapshot; only after the primary storage returns `accepted` is the whole snapshot published to the current chat in one go.

Therefore, when persistence fails or goes pending, the nodes, processed floor/hash, journal, and counts in the current session all stay at the last confirmed version. The pending-commit snapshot is stored in recovery material by chat identity; a retry uses only that chat's snapshot, and after switching to another chat it will not borrow the new chat's running graph, nor publish a late result there.

## Rollback on history changes

For the processed prefix, extraction-relevant projections are recorded per message: user/system/assistant role, body text, speaker, and current swipe. BME's own hide markers do not cause the same assistant message to be misjudged as system; a real change of role, body, speaker, or swipe marks it dirty.

When the host's delete, edit, and swipe events arrive, the chat array has already changed. Edit/swipe message ids and explicit deletion-index metadata can locate the change directly; the ordinary payload of `MESSAGE_DELETED` is just the new `chat.length` after deletion and cannot pass as the starting point of a mid-chat deletion, so in that case the first structural difference must be found from the per-message identity records. The event path immediately writes a durable dirty checkpoint, then waits for host state to stabilize before performing the rollback; pure display text, images, and later writes by other plugins do not automatically trigger re-extraction.

Delete/structure-change transactions only roll back:

```
Detect history change
  → Prefer reverse-applying the affected batch journals
  → For legacy-format journals, use the corresponding snapshotBefore
  → Persist and publish the rolled-back stable graph in one go
```

This path does not call the LLM, does not replay the suffix, does not clear the whole vector store, and does not automatically wake extraction afterwards. When journal coverage is insufficient, it keeps the dirty checkpoint and stops, never automatically doing a full rebuild because of one deleted floor. A later, user-initiated extraction is a separate independent transaction.

Consecutive floor changes are coalesced by a single-flight coordinator: a new change raises the target revision and terminates the old generation; after the old generation finishes compensating, it must continue processing the latest revision; recall may only wait on the same transaction barrier and cannot proceed from an uncommitted graph.

## Render-slice protection

SillyTavern may render only the latest N messages in the DOM (a performance optimization). If ST-BME mistakes this "render slice" for "the full chat history got shorter", it would wrongly clear the runtime graph.

> When ST-BME detects that the current `context.chat` is probably just the latest-N render slice, it pauses destructive history recovery to avoid wrongly clearing. `inspectHistoryMutation()` skips this kind of render-slice misjudgment.

See [`hide-and-render.md`](hide-and-render.en.md) for details.

## Restore Lock

Rollback persistence is asynchronous. If midway the user switches chats or triggers another floor change, data could be corrupted.

> Restore Lock blocks graph-mutation operations during a floor rollback. The mutation gate (`ensureGraphMutationReady` / `getGraphMutationBlockReason`) returns a pause reason instead of letting mutations punch through.

When a rollback starts, it freezes the chat snapshot and a structural fingerprint (message UID, swipe UID, role, and position; excluding body text and plugin attachments). Before and after persistence, chat identity, the structural fingerprint, and the AbortSignal are all validated together: switching to another chat, or the structure changing again within the same chat, both abort, compensate the graph from before the rollback started, and keep the earliest dirty checkpoint; later writes of images/display text will not repeatedly restart the rollback. Restore Lock uses an owner token; a late `finally` from an old chat cannot release the new chat's lock.

An ordinary delete only rolls back the old floor's graph effects. Reroll/swipe is a separate explicit workflow: commit the rollback first, then the new reply goes through its normal extraction flow. The empty assistant of an overswipe only persists an `awaiting-replacement` checkpoint, and no extraction is done on empty text. The parent user floor's `bme_recall` is preserved throughout this process, and reroll does not re-run ENA.

## Relationship to the control plane

History safety is essentially an application of the control plane's identity/persistence invariants:

- The four-channel identity separation ensures that recovery never treats another chat's identity as the current chat.
- The persistence reducer ensures pending/accepted state flows correctly during recovery.
- Recovery-only tiers (shadow/metadata) cannot advance confirmation state, so temporary data used for recovery is never mistaken for "safely persisted".

See [`../architecture/control-plane.md`](../architecture/control-plane.en.md) for details.

## Notes on manual extraction

If manual extraction is triggered while a floor rollback has not finished, it is paused by Restore Lock; once the rollback completes it runs as an independent transaction. Recall likewise respects the stable-read barrier: it doesn't start a separate rollback round just for recall, and doesn't skip past a failed/pending-persistence rollback state.
