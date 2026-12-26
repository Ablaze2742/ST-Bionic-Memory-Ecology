import assert from "node:assert/strict";

import {
  baseLevelActivation,
  hybridScore,
  primingScoreFromActivation,
  recordAccessTurn,
  reinforceAccess,
  resolveCurrentTurn,
  strengthenCoRecalledEdges,
  turnDecayFactor,
} from "../retrieval/dynamics.js";
import {
  buildTemporalAdjacencyMap,
  getEffectiveEdgeStrength,
} from "../graph/graph.js";
import { installResolveHooks, toDataModuleUrl } from "./helpers/register-hooks-compat.mjs";
import { rollbackBatch } from "../runtime/runtime-state.js";

// compressor.js pulls in host modules; shim them like the other tests do
const shim = (source) => toDataModuleUrl(source);
installResolveHooks([
  {
    specifiers: ["../../../extensions.js", "../../../../extensions.js", "../../../../../extensions.js"],
    url: shim("export const extension_settings = {}; export function getContext() { return null; }"),
  },
  {
    specifiers: ["../../../../script.js", "../../../../../script.js"],
    url: shim("export function getRequestHeaders() { return {}; } export function substituteParamsExtended(t = '') { return String(t ?? ''); }"),
  },
  {
    specifiers: ["../../../openai.js", "../../../../openai.js"],
    url: shim("export const chat_completion_sources = {}; export async function sendOpenAIRequest() { return { choices: [{ message: { content: '{}' } }] }; }"),
  },
]);
const { sleepCycle } = await import("../maintenance/compressor.js");

const close = (a, b, eps = 0.01) =>
  assert.ok(Math.abs(a - b) <= eps, `${a} not within ${eps} of ${b}`);

// ---- Change 1: importance is no longer touched ----
{
  const node = { id: "n", importance: 6, seq: 0, accessCount: 0 };
  reinforceAccess(node, 5);
  assert.equal(node.importance, 6);
  assert.equal(node.accessCount, 1);
  assert.ok(Number.isFinite(node.lastAccessTime));
}

// ---- Change 2: base-level activation ----
{
  // values from the plan's table (d = 0.5)
  const everyTurn = { seq: 0, accessSeqs: Array.from({ length: 10 }, (_, i) => 100 + i) };
  close(baseLevelActivation(everyTurn, 109), 1.61);
  close(primingScoreFromActivation(1.61), 0.93);

  const oneAgo = { seq: 99, accessSeqs: [99] };
  close(baseLevelActivation(oneAgo, 100), -0.35);
  close(primingScoreFromActivation(-0.35), 0.66);

  close(baseLevelActivation({ accessSeqs: [0] }, 100), -2.31);
  close(primingScoreFromActivation(-2.31), 0.21);
  close(primingScoreFromActivation(-3.45), 0.08);

  // future turns are ignored
  assert.equal(baseLevelActivation({ accessSeqs: [50] }, 10), -Infinity);
  const mixed = { accessSeqs: [5, 50] };
  assert.equal(baseLevelActivation(mixed, 5), baseLevelActivation({ accessSeqs: [5] }, 5));

  // a turn recorded twice counts once
  const node = { seq: 0 };
  assert.equal(recordAccessTurn(node, 10), true);
  assert.equal(recordAccessTurn(node, 10), false);
  assert.deepEqual(node.accessSeqs, [0, 10]); // seeded with own seq

  // B falls as turns pass, rises with each new recall
  const n2 = { seq: 0, accessSeqs: [10] };
  assert.ok(baseLevelActivation(n2, 20) > baseLevelActivation(n2, 200));
  const before = baseLevelActivation(n2, 20);
  recordAccessTurn(n2, 20);
  assert.ok(baseLevelActivation(n2, 20) > before);

  // history is capped at 30
  const big = { seq: 0 };
  for (let t = 1; t <= 50; t++) recordAccessTurn(big, t);
  assert.equal(big.accessSeqs.length, 30);
  assert.equal(big.accessSeqs.at(-1), 50);
}

// ---- priming term in hybridScore: off by default, on with weight ----
{
  const base = { graphScore: 1, vectorScore: 0.5, importance: 5, createdTime: 0, seq: 0, currentTurn: 10 };
  const off = hybridScore({ ...base, priming: 1 });
  const offExplicit = hybridScore({ ...base, priming: 0 });
  assert.equal(off, offExplicit);
  const on = hybridScore({ ...base, priming: 1 }, { primingWeight: 0.1 });
  const onZero = hybridScore({ ...base, priming: 0 }, { primingWeight: 0.1 });
  assert.ok(on > onZero);
}

// ---- Change 3: learned link strength ----
{
  const mk = (id, from, to, extra = {}) => ({ id, fromId: from, toId: to, strength: 0.5, edgeType: 0, ...extra });
  const graph = {
    edges: [mk("e1", "a", "b"), mk("e2", "a", "c", { edgeType: 255 }), mk("e3", "a", "z")],
  };
  const nodes = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.equal(strengthenCoRecalledEdges(graph, nodes, 10), 1);
  const e1 = graph.edges[0];
  assert.equal(e1.strength, 0.5); // original never changed
  close(e1.learned, 0.02, 1e-9);
  assert.equal(e1.learnedSeq, 10);
  assert.equal(graph.edges[1].learned, undefined); // contradicts untouched
  assert.equal(graph.edges[2].learned, undefined); // not co-recalled

  // decays by lambda per turn, gains eta per co-recall
  strengthenCoRecalledEdges(graph, nodes, 110);
  close(e1.learned, 0.02 * Math.pow(0.995, 100) + 0.02, 1e-9);

  // effective strength never exceeds 1
  const hot = { strength: 0.99, learned: 0.5, learnedSeq: 5 };
  assert.equal(getEffectiveEdgeStrength(hot, 5), 1);
  // without a turn only base strength
  assert.equal(getEffectiveEdgeStrength(hot), 0.99);

  // diffusion adjacency uses effective strength only when enabled
  const g2 = {
    nodes: [{ id: "a" }, { id: "b" }],
    edges: [mk("e", "a", "b", { learned: 0.2, learnedSeq: 7 })],
  };
  const off = buildTemporalAdjacencyMap(g2, { includeTemporalLinks: false });
  assert.equal(off.get("a")[0].strength, 0.5);
  const on = buildTemporalAdjacencyMap(g2, {
    includeTemporalLinks: false,
    enableLearnedLinks: true,
    currentTurn: 7,
  });
  close(on.get("a")[0].strength, 0.7, 1e-9);
}

// ---- Change 4: turns instead of wall-clock ----
{
  assert.equal(turnDecayFactor(10, 10), 1);
  assert.ok(turnDecayFactor(0, 300) < turnDecayFactor(0, 30));
  assert.ok(turnDecayFactor(0, 1e6) >= 0.8);
  // turn decay ignores createdTime
  const a = hybridScore({ graphScore: 1, createdTime: 0, seq: 5, currentTurn: 6 });
  const b = hybridScore({ graphScore: 1, createdTime: Date.now(), seq: 5, currentTurn: 6 });
  assert.equal(a, b);
  assert.equal(resolveCurrentTurn(undefined, { lastProcessedSeq: 41 }), 42);
  assert.equal(resolveCurrentTurn(7, { lastProcessedSeq: 41 }), 7);
  assert.equal(resolveCurrentTurn(undefined, {}), undefined);

  // sleepCycle: a chat paused for a week of real time archives nothing new
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  const graph = {
    lastProcessedSeq: 100,
    nodes: [
      { id: "old", type: "event", importance: 5, accessCount: 0, seq: 98, createdTime: weekAgo, archived: false },
    ],
    edges: [],
  };
  assert.equal(sleepCycle(graph, { forgetThreshold: 0.5 }).forgotten, 0); // inside 10-turn grace
  assert.equal(graph.nodes[0].archived, false);
  // genuinely old-in-turns, never recalled, low importance -> forgotten
  graph.nodes.push({ id: "stale", type: "event", importance: 2, accessCount: 0, seq: 0, createdTime: Date.now(), archived: false });
  assert.equal(sleepCycle(graph, { forgetThreshold: 0.5 }).forgotten, 1);
  assert.equal(graph.nodes[1].archived, true);
  // no turn info at all -> forget nothing
  assert.equal(sleepCycle({ nodes: graph.nodes, edges: [] }, {}).forgotten, 0);
}

// ---- rollback prunes recall history past the change point ----
{
  const graph = {
    nodes: [{ id: "n", accessSeqs: [1, 5, 20, 30] }],
    edges: [{ id: "e", fromId: "n", toId: "n", learnedSeq: 40, learned: 0.1 }],
    historyState: {},
    batchJournal: [],
  };
  rollbackBatch(graph, { processedRange: [10, 20] });
  assert.deepEqual(graph.nodes[0].accessSeqs, [1, 5]);
  assert.equal(graph.edges[0].learnedSeq, 10);
}

// ---- panel wiring ----
{
  const { bindPrimingSettings, syncPrimingSettings } = await import("../ui/panel-priming-settings.js");
  const { defaultSettings } = await import("../runtime/settings-defaults.js");
  const shown = {};
  syncPrimingSettings(defaultSettings, {
    setCheckboxValue: (id, v) => (shown[id] = v),
    setInputValue: (id, v) => (shown[id] = v),
  });
  assert.equal(shown["bme-setting-recall-priming-enabled"], false);
  assert.equal(shown["bme-setting-recall-priming-weight"], 0.1);
  assert.equal(shown["bme-setting-recall-turns-per-day"], 30);

  const patches = [];
  const binders = {};
  const reg = (kind) => (id, ...args) => (binders[id] = { kind, cb: args.at(-1) });
  bindPrimingSettings({
    bindCheckbox: reg("checkbox"),
    bindFloat: reg("float"),
    bindNumber: reg("int"),
    patchSettings: (p) => patches.push(p),
  });
  binders["bme-setting-recall-priming-enabled"].cb(true);
  binders["bme-setting-recall-priming-decay"].cb(0.7);
  binders["bme-setting-recall-turns-per-day"].cb(50);
  assert.deepEqual(patches, [
    { recallEnablePriming: true },
    { recallPrimingDecay: 0.7 },
    { recallTurnsPerDay: 50 },
  ]);
  assert.equal(binders["bme-setting-recall-turns-per-day"].kind, "int");
}

console.log("priming-dynamics tests passed");
