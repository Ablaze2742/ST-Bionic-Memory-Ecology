# ENA Planner

[中文](ena-planner.md) · **English**

ENA Planner is an optional plot-planning capability built into ST-BME. It is off by default and only takes part in sending new messages after the user explicitly enables it. It is not a separate memory system: planning reads BME's recall results, and normal generation is still handled by BME's recall and persistence pipeline.

Entry points: `ena-planner/`, `runtime/planner-recall-controller.js`, `runtime/reroll-recall-input.js`, `runtime/generation-recall-transactions.js`, `ui/panel-ena-sections.js`.

## Behavior boundaries

- When a new user message is sent through ST's send button or a standard Enter, and ENA is enabled, it plans first and then sends.
- When ENA is off, sending is not intercepted, and BME's normal recall runs as usual.
- Generations with no new user floor, such as `swipe`, `regenerate`, and `continue`, do not run ENA; reroll reuses the recall already persisted on the parent user floor.
- Trivial input and input that already carries `<plot>` skip planning according to configuration.
- Enter detection reuses ST's `shouldSendOnEnter()`, and does not swallow mobile line breaks, IME composition, or Shift/Ctrl/Alt combinations.
- Third-party code that calls `Generate()` directly, bypassing ST's send button/keyboard entry, does not trigger ENA; it still enters BME's normal generation recall hooks.

## New-message pipeline

```text
Intercept one send
  → Capture the current chat lease and the original textarea
  → Run one BME planning recall with the original user input
  → Read character card, world books, recent replies, historical plot, and task presets
  → Call the planner LLM, filter think, and keep the configured tags
  → Establish a single planner turn handoff
  → Synchronously write back "original input + planning output" and reuse ST's send button
  → GENERATION_AFTER_COMMANDS validates the handoff against this generation
  → Normal recall reuses the planning recall; if the planning recall is empty, run fresh recall
  → MESSAGE_SENT binds recall and plot to the new user floor in one step
```

A planning task is bound by the chat lease and AbortSignal across every `await`. If another chat is switched to/loaded, or the input is rewritten by outside code, the old task is cancelled and nothing is sent; if the planner request fails within the same chat, the original text is restored and sending continues normally, so a planner fault never swallows the user's message.

There is exactly one source of truth for prompt blocks and generation parameters: BME's `planner` task profile. The ENA configuration keeps no copy of the old prompt, and does not migrate or fall back from legacy configuration or LittleWhiteBox files. LLM connection selection uses the BME LLM preset in the ENA panel; when unspecified, it follows BME's current global LLM configuration.

## Single-turn handoff

After planning completes, only one short-lived record, isolated by chatId, is established:

```js
{
  chatId,
  rawUserInput,
  plannerAugmentedMessage,
  result,                 // optional: non-empty planning recall result
  injectionText,          // optional: non-empty memory injection block
  plannerPlotRecord,      // optional: structured plot plan
  matchedGenerationId
}
```

`GENERATION_AFTER_COMMANDS` reads it only in a fresh normal generation, and first confirms that the host's frozen input is `plannerAugmentedMessage`. After confirmation, the recall query reverts to `rawUserInput`:

- With a non-empty `result + injectionText`: the recall already completed in the planning stage is reused through `cachedRecallPayload`, with no second retrieval.
- When the planning recall is empty: no empty cache is created and normal recall continues to compute; as long as there is a plot, the turn handoff still keeps the original-input mapping and the plot record.
- Reroll/history generation: the planner turn handoff is not read, marked, or consumed at all.

ST executes user-input Regex and macro substitution before a user floor is stored, so the final `message.mes` is not necessarily character-for-character equal to the textarea. The handoff is first bound to exactly one `matchedGenerationId`, and then `MESSAGE_SENT` atomically consumes and persists it using verification of the same generation as the required evidence — this is compatible with ST's message rewriting, and will not claim the next send.

## Per-chat persistence

This round's recall is written on the user floor:

```text
message.extra.bme_recall
```

The planning record is written on the same user floor:

```js
message.extra.st_bme_plot = {
  version: 1,
  rawUserInput,
  plannerAugmentedMessage,
  plannerRecallInjectionText, // snapshot of the memory injection actually received in the planning stage
  plotText,
  plotBlocks,
  inputHash,
  createdAt,
  recallHandoffId,
  taskResults: []
}
```

Both are written by the same `MESSAGE_SENT` handoff and trigger one chat save. Subsequent planning prefers the structured `st_bme_plot`; when the count is insufficient, it can still top up from `<plot>` in the chat body, but never mixes `<note>` / `<state>` into the historical plot.

## Configuration scope

ENA user-level preferences and logs are saved in `STBME_EnaPlanner.json`; they do not carry chat memory. The recall/plot data that follows the chat exists only in the corresponding chat record's `message.extra`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Must be explicitly enabled |
| `skipIfPlotPresent` | `true` | Do not plan again when a plot is already present |
| `plotCount` | `2` | Number of historical plans to read |
| `responseKeepTags` | plot, note, plot-log, state | Tags kept in planning output |
| `includeGlobalWorldbooks` | `false` | Whether to also read global world books |
| `logsPersist` / `logsMax` | `true` / `20` | Planning log policy |

Streaming, temperature, top-p, top-k, penalty, and max tokens all come from the current `planner` task profile.
