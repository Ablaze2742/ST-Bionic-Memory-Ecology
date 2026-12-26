// ST-BME: 记忆动力学模块
// 实现访问强化、时间衰减、混合评分 — 来自 PeroCore 的核心创新

import { getEffectiveEdgeStrength } from "../graph/graph.js";

// ==================== 启动效应（priming）：以聊天楼层（turn）为时间单位 ====================
// 1 turn = 1 条 SillyTavern 消息（楼层）；node.seq 即该节点来源楼层号。

/** accessSeqs 最多保留的最近召回次数 */
export const ACCESS_SEQS_LIMIT = 30;
/** ACT-R 默认衰减率 d */
export const DEFAULT_PRIMING_DECAY = 0.5;
/** 学习到的边强度：每次共同召回的增量 η */
export const DEFAULT_LINK_LEARNING_RATE = 0.02;
/** 学习到的边强度：每 turn 的衰减系数 λ */
export const DEFAULT_LINK_LEARNING_LAMBDA = 0.995;
/** 一个“自然日”折合多少 turn（用于把原先按真实时间的规则换算成 turn） */
export const DEFAULT_TURNS_PER_DAY = 30;

function toFiniteTurn(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

/**
 * 解析“当前 turn”：优先用调用方给出的 currentTurn（聊天楼层数），
 * 否则退回到图谱已处理到的楼层 + 1；都没有时返回 undefined（沿用真实时间规则）。
 *
 * @param {number} [explicitTurn]
 * @param {object} [graph]
 * @returns {number|undefined}
 */
export function resolveCurrentTurn(explicitTurn, graph = null) {
    const explicit = toFiniteTurn(explicitTurn);
    if (explicit !== null && explicit >= 0) return explicit;
    const processed = toFiniteTurn(graph?.lastProcessedSeq);
    if (processed !== null && processed >= 0) return processed + 1;
    return undefined;
}

/**
 * 把设置映射成 retrieve() 的 priming / turn 选项（默认全部关闭，沿用旧行为）。
 *
 * @param {object} settings
 * @param {{chat?: unknown[]}} [context] - SillyTavern 上下文（用 chat.length 作为当前 turn）
 */
export function buildPrimingRetrieveOptions(settings = {}, context = {}) {
    return {
        currentTurn: Array.isArray(context?.chat) ? context.chat.length : undefined,
        turnsPerDay: settings.recallTurnsPerDay ?? DEFAULT_TURNS_PER_DAY,
        enablePriming: settings.recallEnablePriming ?? false,
        primingWeight: settings.recallPrimingWeight ?? 0.1,
        primingDecay: settings.recallPrimingDecay ?? DEFAULT_PRIMING_DECAY,
        enableLearnedLinks: settings.recallEnableLearnedLinks ?? false,
        learnedLinkRate: settings.recallLearnedLinkRate ?? DEFAULT_LINK_LEARNING_RATE,
        learnedLinkLambda: settings.recallLearnedLinkLambda ?? DEFAULT_LINK_LEARNING_LAMBDA,
    };
}

/**
 * 访问强化：节点被召回/注入时调用
 * - accessCount += 1
 * - lastAccessTime 更新（仅用于展示）
 * - 若给出当前 turn：把它记入 accessSeqs（同一 turn 只记一次，保留最近 30 次）
 *
 * importance 保持为提取 LLM 给出的值，不再因召回而改变。
 *
 * @param {object} node
 * @param {number} [turn] - 当前聊天楼层号
 */
export function reinforceAccess(node, turn = undefined) {
    node.accessCount = (node.accessCount || 0) + 1;
    node.lastAccessTime = Date.now();
    recordAccessTurn(node, turn);
}

/**
 * 记录一次曝光（召回/注入）发生的 turn。
 * 旧节点没有 accessSeqs 时，用自身 seq 作为首次曝光（创建即第一次接触）。
 *
 * @param {object} node
 * @param {number} turn
 * @returns {boolean} 是否新增了记录
 */
export function recordAccessTurn(node, turn) {
    const t = toFiniteTurn(turn);
    if (!node || t === null) return false;
    if (!Array.isArray(node.accessSeqs)) {
        const seed = toFiniteTurn(node.seq);
        node.accessSeqs = seed === null ? [] : [seed];
    }
    if (node.accessSeqs.includes(t)) return false;
    node.accessSeqs.push(t);
    node.accessSeqs.sort((x, y) => x - y);
    if (node.accessSeqs.length > ACCESS_SEQS_LIMIT) {
        node.accessSeqs.splice(0, node.accessSeqs.length - ACCESS_SEQS_LIMIT);
    }
    return true;
}

/**
 * ACT-R 基础水平激活（以 turn 计）：
 * B = ln Σ_k (t - s_k + 1)^(-d)
 * 大于 t 的 s_k（消息被删除后可能出现）会被忽略。
 *
 * @param {object} node
 * @param {number} t - 当前 turn
 * @param {number} [d=0.5]
 * @returns {number} B；没有有效曝光时为 -Infinity
 */
export function baseLevelActivation(node, t, d = DEFAULT_PRIMING_DECAY) {
    const now = toFiniteTurn(t);
    if (!node || now === null) return -Infinity;
    let seqs = node.accessSeqs;
    if (!Array.isArray(seqs)) {
        const seed = toFiniteTurn(node.seq);
        seqs = seed === null ? [] : [seed];
    }
    const decay = Number.isFinite(Number(d)) ? Number(d) : DEFAULT_PRIMING_DECAY;
    let sum = 0;
    for (const raw of seqs) {
        const s = toFiniteTurn(raw);
        if (s === null || s > now) continue;
        sum += Math.pow(now - s + 1, -decay);
    }
    return sum > 0 ? Math.log(sum) : -Infinity;
}

/**
 * 把 B 压缩到 0–1：以 -1 为中心的 logistic。
 * @param {number} activation
 * @returns {number}
 */
export function primingScoreFromActivation(activation) {
    if (!Number.isFinite(activation)) return 0;
    return 1 / (1 + Math.exp(-(activation + 1)));
}

/**
 * 节点的启动分数 [0, 1]
 */
export function primingScore(node, t, d = DEFAULT_PRIMING_DECAY) {
    return primingScoreFromActivation(baseLevelActivation(node, t, d));
}

/**
 * 计算时间衰减因子
 * 使用对数衰减（PeroCore 方式）而非指数衰减：
 * factor = 0.8 + 0.2 / (1 + ln(1 + Δt_days))
 *
 * 特点：久远但重要的记忆不会快速消失
 * - Δt = 0天 → factor = 1.0
 * - Δt = 1天 → factor ≈ 0.93
 * - Δt = 7天 → factor ≈ 0.89
 * - Δt = 30天 → factor ≈ 0.85
 * - Δt = 365天 → factor ≈ 0.83
 *
 * @param {number} createdTime - 创建时间戳(ms)
 * @param {number} [now] - 当前时间戳(ms)
 * @returns {number} 衰减因子 [0.8, 1.0]
 */
export function timeDecayFactor(createdTime, now = Date.now()) {
    const deltaDays = Math.max(0, (now - createdTime) / (1000 * 60 * 60 * 24));
    return 0.8 + 0.2 / (1 + Math.log(1 + deltaDays));
}

/**
 * 以聊天 turn 计的时间衰减因子：与 timeDecayFactor 同形，
 * 但 Δt_days = (t - seq) / turnsPerDay，因此离开聊天一周不会让记忆变“旧”。
 *
 * @param {number} seq - 节点来源楼层号
 * @param {number} currentTurn - 当前 turn
 * @param {number} [turnsPerDay=30] - k：多少 turn 算“一天”
 * @returns {number} [0.8, 1.0]
 */
export function turnDecayFactor(seq, currentTurn, turnsPerDay = DEFAULT_TURNS_PER_DAY) {
    const k = Math.max(1, Number(turnsPerDay) || DEFAULT_TURNS_PER_DAY);
    const deltaDays = Math.max(0, (Number(currentTurn) - Number(seq)) / k);
    return 0.8 + 0.2 / (1 + Math.log(1 + deltaDays));
}

/**
 * 混合评分公式
 * FinalScore = (GraphScore×α + VecScore×β + ImportanceNorm×γ) × TimeDecay
 *
 * 默认权重：α=0.6, β=0.3, γ=0.1
 *
 * @param {object} params
 * @param {number} params.graphScore - 图扩散能量得分 [0, 2]
 * @param {number} params.vectorScore - 向量相似度 [0, 1]
 * @param {number} params.importance - 节点重要性 [0, 10]
 * @param {number} params.createdTime - 节点创建时间
 * @param {number} [params.seq] - 节点来源楼层号（与 currentTurn 一起给出时改用 turn 衰减）
 * @param {number} [params.currentTurn] - 当前 turn
 * @param {number} [params.turnsPerDay] - k
 * @param {number} [params.priming] - 启动分数 [0, 1]（权重 primingWeight 默认 0 = 关闭）
 * @param {object} [weights] - 权重配置
 * @returns {number} 最终得分
 */
export function hybridScore({
    graphScore = 0,
    vectorScore = 0,
    lexicalScore = 0,
    importance = 5,
    createdTime = Date.now(),
    seq = undefined,
    currentTurn = undefined,
    turnsPerDay = DEFAULT_TURNS_PER_DAY,
    priming = 0,
}, weights = {}) {
    const alpha = weights.graphWeight ?? 0.6;
    const beta = weights.vectorWeight ?? 0.3;
    const gamma = weights.importanceWeight ?? 0.1;
    const delta = weights.lexicalWeight ?? 0;
    const epsilon = weights.primingWeight ?? 0;

    // 归一化
    const normGraph = Math.max(0, Math.min(1, graphScore / 2.0)); // PEDSA 能量范围 [-2, 2] → [0, 1]
    const normVec = Math.max(0, Math.min(1, vectorScore));
    const normLexical = Math.max(0, Math.min(1, lexicalScore));
    const normImportance = Math.max(0, Math.min(1, importance / 10.0));
    const normPriming = Math.max(0, Math.min(1, Number(priming) || 0));
    const totalWeight = Math.max(
        1e-6,
        Math.max(0, alpha) + Math.max(0, beta) + Math.max(0, gamma) + Math.max(0, delta) + Math.max(0, epsilon),
    );

    const baseScore =
        (normGraph * alpha +
            normVec * beta +
            normLexical * delta +
            normImportance * gamma +
            normPriming * epsilon) /
        totalWeight;
    const useTurns =
        Number.isFinite(Number(currentTurn)) && Number.isFinite(Number(seq));
    const decay = useTurns
        ? turnDecayFactor(seq, currentTurn, turnsPerDay)
        : timeDecayFactor(createdTime);

    return baseScore * decay;
}

/**
 * 边权衰减（遗留辅助函数，主路径未调用；见下面的 learned 链接强度）
 * 长期未被激活的边降低强度，只降低到最低 0.1，不会归零。
 *
 * @param {object[]} edges
 * @param {Set<string>} activatedEdgeIds - 最近被激活（出现在扩散路径上）的边 ID
 * @param {number} [decayRate=0.02] - 每次调用的衰减量
 */
export function decayEdgeWeights(edges, activatedEdgeIds = new Set(), decayRate = 0.02) {
    for (const edge of edges) {
        if (activatedEdgeIds.has(edge.id)) {
            // 被激活的边轻微加强
            edge.strength = Math.min(1.0, edge.strength + decayRate * 0.5);
        } else {
            // 未被激活的边轻微衰减
            edge.strength = Math.max(0.1, edge.strength - decayRate);
        }
    }
}

/**
 * 赫布式链接学习：共同被召回的记忆之间，已有的链接获得一份独立的 learned 强度。
 * - 不修改 edge.strength（提取 LLM 有意设定的强度）
 * - 先把 learned 衰减到当前 turn，再加 η，并设 learnedSeq = t
 * - 跳过 contradicts 抑制边（edgeType 255）和已失效的边
 *
 * @param {object} graph
 * @param {object[]} selectedNodes
 * @param {number} t - 当前 turn
 * @param {{eta?: number, lambda?: number, onEdgeChanged?: Function}} [options]
 * @returns {number} 被强化的边数
 */
export function strengthenCoRecalledEdges(graph, selectedNodes, t, options = {}) {
    const now = toFiniteTurn(t);
    if (!graph || now === null || !Array.isArray(graph.edges)) return 0;
    const eta = Number.isFinite(Number(options.eta))
        ? Number(options.eta)
        : DEFAULT_LINK_LEARNING_RATE;
    const lambda = Number.isFinite(Number(options.lambda))
        ? Number(options.lambda)
        : DEFAULT_LINK_LEARNING_LAMBDA;
    const ids = new Set((selectedNodes || []).map((node) => node?.id).filter(Boolean));
    if (ids.size < 2) return 0;
    let changed = 0;
    for (const edge of graph.edges) {
        if (!ids.has(edge.fromId) || !ids.has(edge.toId)) continue;
        if (edge.edgeType === 255) continue;
        if (edge.invalidAt && edge.invalidAt <= Date.now()) continue;
        const decayed = decayedLearned(edge, now, lambda);
        edge.learned = Math.min(1, decayed + eta);
        edge.learnedSeq = now;
        changed++;
        options.onEdgeChanged?.(edge);
    }
    return changed;
}

function decayedLearned(edge, t, lambda) {
    const learned = Number(edge.learned) || 0;
    if (learned <= 0) return 0;
    const since = Number.isFinite(Number(edge.learnedSeq))
        ? Math.max(0, t - Number(edge.learnedSeq))
        : 0;
    return learned * Math.pow(lambda, since);
}

export { getEffectiveEdgeStrength };

/**
 * 批量对选中节点执行访问强化
 * @param {object[]} nodes - 被召回的节点列表
 * @param {number} [turn] - 当前聊天楼层号
 */
export function reinforceAccessBatch(nodes, turn = undefined) {
    for (const node of nodes) {
        reinforceAccess(node, turn);
    }
}
