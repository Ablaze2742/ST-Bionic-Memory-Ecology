# 图扩散与动态评分

**中文** · [English](diffusion-and-dynamics.en.md)

检索管线里两个核心数值算法：图扩散（PEDSA 扩散激活）和混合评分（含访问强化/时间衰减）。

## 图扩散（PEDSA）

实现在 `retrieval/diffusion.js`，是 PEDSA 式的扩散激活（spreading activation）。这是 JS 单线程的简化实现（无 Rayon/SIMD，见文件头注释）。

### 核心公式

```
E_{t+1}(j) = Σ E_t(i) × W_ij × D_decay
```

能量从种子节点沿边扩散，每步衰减。

### 默认参数

| 参数 | 默认 | 含义 |
| --- | --- | --- |
| `maxSteps` | 2 | 扩散步数 |
| `decayFactor` | 0.6 | 每步衰减 |
| `topK` | 100 | 保留节点数（按绝对能量） |
| `minEnergy` | 0.01 | 能量过滤下限 |
| `maxEnergy` / clamp | 2.0 / -2.0 | 能量上下限 |
| `teleportAlpha` | 0.0（检索路径用 0.15） | PPR 式传送 |
| `inhibitMultiplier` | 2.0 | 抑制边放大 |

### 种子构建

种子能量被夹在 `[-2, 2]`，同 ID 累加。

- **常规召回种子**：向量命中 `energy = score`，精确名称/标题锚点 `energy = 2.0`。
- **交叉/残差种子**：向量命中、精确锚点 2.0、残差命中按 score、事件邻居 `1.5 × edge.strength`。

### 扩散步骤

对每个活跃节点的每条出边：

- **正向传播**：`propagated = energy × strength × decayFactor × (1 - teleportAlpha)`
- **抑制边**（edge type 255）：`propagated = -|energy| × strength × decayFactor × inhibitMultiplier`

累加到下一步能量，夹紧并按 `|energy| >= minEnergy` 过滤。`teleportAlpha > 0` 时对初始种子做 PPR 式传送：`teleported = (1 - teleportAlpha) × current + teleportAlpha × seedEnergy`。动态剪枝保留绝对能量 top K。

### 排序

`diffuseAndRank()` 只保留正能量节点，按能量降序（同分按 nodeId）输出 `{nodeId, energy}`。

### 时序合成边

扩散使用 `buildTemporalAdjacencyMap()` 注入时序链接。默认 `enableTemporalLinks=true`、`temporalLinkStrength=0.2`——让时间上相邻的记忆之间有弱连接，帮助按时间线扩散。

## 混合评分

实现在 `retrieval/dynamics.js`。

### 公式

```
FinalScore = (normGraph×α + normVec×β + normLexical×δ + normImportance×γ + priming×ε) / totalWeight × TimeDecay
```

> 注意：`dynamics.js` 头注释的公式省略了词法分，实际代码包含 `lexicalScore`（启用词法增强时）。

### 权重默认

| 权重 | 默认 | 信号 |
| --- | --- | --- |
| `graphWeight` (α) | 0.6 | 图扩散邻近度 |
| `vectorWeight` (β) | 0.3 | 向量相似度 |
| `importanceWeight` (γ) | 0.1 | 节点重要度 |
| `lexicalWeight` (δ) | 0（常规召回默认 0.18） | 词法匹配 |
| `primingWeight` (ε) | 0（启用 priming 后默认 0.1） | ACT-R 启动分数（见下） |

### 归一化

```
normGraph      = clamp(graphScore / 2.0, 0, 1)
normVec        = clamp(vectorScore, 0, 1)
normLexical    = clamp(lexicalScore, 0, 1)
normImportance = clamp(importance / 10.0, 0, 1)
```

### 时间衰减

```
deltaDays = max(0, (t - node.seq) / k)        // k = recallTurnsPerDay，默认 30 turn 算“一天”
factor    = 0.8 + 0.2 / (1 + ln(1 + deltaDays))
```

越新的记忆衰减因子越接近 1，越旧越接近 0.8（不会衰减到 0，保留底线）。衰减按聊天 turn 计，不再看真实时间：离开聊天一周不会让记忆变旧。只有拿不到当前 turn 时才退回旧的真实时间公式（`timeDecayFactor`）。

## 访问强化、启动效应与链接学习

> 时间单位是**聊天 turn**：1 条 SillyTavern 消息（楼层）= 1 turn，用户和 AI 消息各算一次。`node.seq` 即节点来源楼层号；“当前 turn”取召回时的 `chat.length`（缺省时退回 `graph.lastProcessedSeq + 1`）。

### 访问强化（`reinforceAccess`）

被召回选中的节点：

```
accessCount += 1
lastAccessTime = now          // 仅用于展示
accessSeqs.push(t)            // 同一 turn 只记一次，保留最近 30 次
```

`importance` 保持提取 LLM 给出的值，**不再**因召回而增加（旧版每次 +0.1，会渗入主动遗忘、压缩和概率召回）。旧节点没有 `accessSeqs` 时，用自身 `seq` 作为首次曝光。概率召回额外拉入的节点在启用 priming 时也会记录 turn。

### 基础水平激活（ACT-R，可选）

`recallEnablePriming`（默认 false）启用后，混合评分多一项 priming：

```
B_i = ln Σ_k (t - s_k + 1)^(-d)        // s_k = accessSeqs；s_k > t 的条目忽略；d 默认 0.5
priming = 1 / (1 + e^{-(B + 1)})       // logistic，中心 -1，压到 0–1
```

`primingWeight`（默认 0.1）进入加权平均的分母和分子；没有有效曝光的节点 priming = 0。常见取值：每个 turn 都被召回（近 10 turn）B≈1.61 → 0.93；1 turn 前召回一次 B≈-0.35 → 0.66；100 turn 前 → 0.21；1000 turn 前 → 0.08。

> 风险：召回提高 B，B 高又更易被召回，长聊天里少数记忆可能挤占其余。如出现同样几条记忆几乎每轮出现，降低 `recallPrimingWeight` 或提高 `recallPrimingDecay`。

### 链接学习（赫布式，可选）

`recallEnableLearnedLinks`（默认 false）启用后，每次召回结束时，已被一条有效链接相连的两个选中节点，其链接获得独立的 `learned` 强度：

```
learned    = min(1, learned × λ^(t - learnedSeq) + η)    // η = 0.02, λ = 0.995
learnedSeq = t
有效强度   = min(1, strength + learned × λ^(t - learnedSeq))
```

- 原始 `edge.strength`（提取 LLM 有意设定的值）从不被修改；扩散构建邻接表时使用有效强度。
- 衰减是惰性的（读取时按 turn 计算），不需要遍历所有链接。约 138 turn 后 `learned` 减半。
- 跳过 `contradicts` 抑制边（edgeType 255）和已失效的边。

### 边衰减（`decayEdgeWeights`，遗留辅助）

```
被激活的边：strength = min(1.0, strength + decayRate × 0.5)
未激活的边：strength = max(0.1, strength - decayRate)
默认 decayRate = 0.02
```

> 说明：该函数仍然在代码里，但检索/写入主路径不调用它——它会让所有未激活链接每次调用都衰减，包括提取 LLM 有意设定的 `updates`（0.9）、`temporal_update`（0.95）。链接学习用独立的 `learned` 字段取代了它。

### 回滚

楼层回滚（`rollbackBatch`）会丢弃变动点之后的 `accessSeqs` 条目，并把 `learnedSeq` 钳到变动点；`learned` 数值本身无法逐次撤销。完整重建会重新提取所有记忆并丢失全部召回历史。
