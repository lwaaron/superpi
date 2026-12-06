/**
 * LLM-as-a-Verifier 的**模型层**：把「模型给一个分」变成「一条可审计的证据」。
 *
 * 来源：论文 arXiv 2607.05391（Kwok / Li / Atreya / Liu / Jiang / Finn / Pavone /
 * Stoica / Mirhoseini，斯坦福·伯克利·NVIDIA）。三层结构：
 *   ① 期望打分（expectation over scoring-token logits）
 *   ② 准则分解（criteria decomposition）
 *   ③ 重复评估（repeated evaluation）
 *
 * ---------------------------------------------------------------------------
 * 为什么这个文件的第一个概念是「退化」而不是「打分」
 *
 * 实测（本机 `lanjingyu/deepseek-v4.1-flash-1017`，2026-12-06）：
 *   输入「50 次测试里 2 次失败，打 0-9」→ 分布 `2:0.819 / 3:0.180` → 期望 **2.18**
 *   这是论文要的信号：落在两个整数之间，单点 argmax 永远给不出来。
 *   **但**同一批实验里多数样本峰值 0.9919~1.0000（完全退化），
 *   还有请求直接拿不到分布（推理预算把正文吃光）。
 *
 * 所以「分布退化」不是异常分支，是**常态之一**。若把它当精度用，
 * 期望值 ≡ argmax，报告会显示「细粒度评分」而实际什么都没多出来 —— 假绿。
 * 本文件的判定纪律：**退化必须被如实标成 `point`，且不计入细粒度证据。**
 *
 * ---------------------------------------------------------------------------
 * 与 `superpi-delivery` 的关系（刻意分工，不重叠）
 *
 *   `verify` 记录的是**机械证据**：命令、退出码、输出、变异对照。
 *   本模块记录的是**语义判断**：这条准则在多大程度上被满足，以及这个判断有多可信。
 *
 *   两者不互相替代：命令绿了不等于需求满足，模型说满足也不等于命令绿了。
 *   谁都不许把自己的证据冒充成对方的。
 *
 * ---------------------------------------------------------------------------
 * 依赖纪律：只用 node 内建 + 本文件内的纯函数。
 * 这样它既能被 `index.js`/扩展引用，也能在 `test/` 里用假数据直接单测，
 * 不需要起 pi、不需要网络、不需要模型。
 */

/* ------------------------------------------------------------------ *
 * 常量：所有阈值集中在这里，禁止散落到调用点
 * ------------------------------------------------------------------ */

/**
 * 峰值概率达到这个值就判为退化。
 *
 * 为什么是 0.99：实测退化样本集中在 0.9919~1.0000，而非退化样本最低到 0.8193。
 * 0.99 落在两簇之间，且偏保守（宁可多报退化，不可把退化当精度）。
 */
export const DEGENERATE_PEAK = 0.99

/** 判为「有信息量的分布」所需的最小候选数（含 argmax 自己）。 */
export const MIN_ALTERNATIVES = 2

/** 单条准则一次评估的分数区间：0..9（与探针和论文口径一致）。 */
export const SCORE_MIN = 0
export const SCORE_MAX = 9

/** 默认重复次数。论文的 repeated evaluation；成本与方差折中。 */
export const DEFAULT_REPEATS = 3

/**
 * 重复评估的方差上限（标准差）。
 * 超过它说明**这条准则本身模糊**，不是模型随机 —— 该换判据，不该加采样。
 */
export const UNSTABLE_SD = 1.0

/** 判定「满足」的期望分下限（0..9 的 70% ≈ 6.3）。 */
export const SATISFIED_AT = 6.3

/** 判定「未满足」的期望分上限。与 SATISFIED_AT 之间是可争议带。 */
export const UNSATISFIED_AT = 3.5

/** 一次评估的终态。 */
export const VERDICT_SATISFIED = 'satisfied'
export const VERDICT_PARTIAL = 'partial'
export const VERDICT_UNSATISFIED = 'unsatisfied'
export const VERDICT_UNSCORED = 'unscored'

/** 证据强度：决定这条判定能不能单独支撑「交付了」。 */
export const EVIDENCE_GRADED = 'graded'
export const EVIDENCE_POINT = 'point'
export const EVIDENCE_NONE = 'none'

/* ------------------------------------------------------------------ *
 * 1. 解析：从 OpenAI 兼容返回体里取回评分 token 的分布
 * ------------------------------------------------------------------ */

/**
 * 找出返回体里所有 token 级概率序列所在的字段名。
 *
 * 为什么不能只看 `logprobs.content`：推理模型（DeepSeek 系列）把概率一并挂在
 * `logprobs.reasoning_content` 上，`content` 可能根本不存在。
 * 实测只认 `content` 会把「支持」误判成「不支持」—— 那会让人放弃一个可用能力，
 * 比漏判更糟。
 */
export function logprobFields(response) {
  const lp = response?.choices?.[0]?.logprobs
  if (!lp || typeof lp !== 'object') return []
  return Object.keys(lp).filter(key => Array.isArray(lp[key]) && lp[key].length)
}

/**
 * 从返回体里提取**评分 token** 的候选分布。
 *
 * 评分场景要求模型只吐一个数字，但实际形态有三种：
 *   a. 正文就是 `7`（content 里一个 token）
 *   b. 推理模型的结论数字落在 reasoning_content 末尾
 *   c. 一个都没有（预算被推理吃光）—— 必须如实返回 undefined，不许编
 *
 * 返回：{ field, index, token, distribution:[{digit, p}], raw:[{token, logprob}] }
 */
export function extractScoreDistribution(response, { maxScan = 64 } = {}) {
  for (const field of logprobFields(response)) {
    const tokens = response.choices[0].logprobs[field]
    // 从后往前：结论数字通常在序列末尾
    const start = tokens.length - 1
    const stop = Math.max(-1, start - maxScan)
    for (let i = start; i > stop; i -= 1) {
      const entry = tokens[i]
      const text = String(entry?.token ?? '')
      // 必须「去掉空白后正好是一位数字」，避免把 "10" 或 "2 个失败" 误当评分
      if (!/^\s*\d\s*$/.test(text)) continue
      if (!Array.isArray(entry.top_logprobs)) continue
      const candidates = entry.top_logprobs
        .filter(alt => /^\s*\d\s*$/.test(String(alt?.token ?? '')) && Number.isFinite(alt?.logprob))
        .map(alt => ({ digit: Number(String(alt.token).trim()), p: Math.exp(alt.logprob) }))
      if (candidates.length < MIN_ALTERNATIVES) continue
      const total = candidates.reduce((sum, c) => sum + c.p, 0)
      if (!(total > 0)) continue
      return {
        field,
        index: i,
        token: text.trim(),
        distribution: candidates.map(c => ({ digit: c.digit, p: c.p / total })),
        raw: entry.top_logprobs.slice(0, 16).map(alt => ({ token: String(alt?.token ?? ''), logprob: alt?.logprob })),
      }
    }
  }
  return undefined
}

/* ------------------------------------------------------------------ *
 * 2. 期望打分：连续分数 + 退化判定
 * ------------------------------------------------------------------ */

/**
 * 对候选分布求数学期望，得到连续分数。
 *
 * 这是论文的第一层，也是唯一能产出「2.18 而不是 2」的地方。
 * 但**它同时必须报告峰值概率**：峰值 ≥ DEGENERATE_PEAK 时，
 * 期望值在数值上等于 argmax，此时它只是「一个带小数的整数」，
 * 不具备细粒度信息。调用方必须能看见这件事。
 */
export function expectationOf(distribution) {
  if (!Array.isArray(distribution) || !distribution.length) return undefined
  const valid = distribution.filter(c => Number.isFinite(c.digit) && Number.isFinite(c.p) && c.p >= 0)
  if (!valid.length) return undefined
  const total = valid.reduce((sum, c) => sum + c.p, 0)
  if (!(total > 0)) return undefined
  const normalized = valid.map(c => ({ digit: c.digit, p: c.p / total }))
  const expectation = normalized.reduce((sum, c) => sum + c.digit * c.p, 0)
  const peak = Math.max(...normalized.map(c => c.p))
  const argmax = normalized.reduce((best, c) => (c.p > best.p ? c : best), normalized[0]).digit
  return {
    expectation,
    peak,
    argmax,
    /** 分布是否退化：退化时期望值没有超出单点判断的信息量。 */
    degenerate: peak >= DEGENERATE_PEAK || normalized.length < MIN_ALTERNATIVES,
    /** 分布熵（自然对数），用于观测「犹豫程度」，不做判定依据。 */
    entropy: -normalized.reduce((sum, c) => (c.p > 0 ? sum + c.p * Math.log(c.p) : sum), 0),
    distribution: normalized.sort((a, b) => b.digit - a.digit),
  }
}

/** 由期望分得到三态判定。可争议带（UNSATISFIED_AT..SATISFIED_AT）单列为 partial。 */
export function verdictOf(expectation) {
  if (!Number.isFinite(expectation)) return VERDICT_UNSCORED
  if (expectation >= SATISFIED_AT) return VERDICT_SATISFIED
  if (expectation <= UNSATISFIED_AT) return VERDICT_UNSATISFIED
  return VERDICT_PARTIAL
}

/* ------------------------------------------------------------------ *
 * 3. 重复评估：把方差变成「这条判据可信吗」的证据
 * ------------------------------------------------------------------ */

function mean(values) {
  return values.reduce((sum, v) => sum + v, 0) / values.length
}

function stddev(values) {
  if (values.length < 2) return 0
  const m = mean(values)
  return Math.sqrt(values.reduce((sum, v) => sum + (v - m) ** 2, 0) / values.length)
}

/**
 * 聚合同一准则的多次评估。
 *
 * 论文的第三层。关键不是「多取平均更准」，而是**方差本身是信息**：
 *   sd 小 + 分布不退化 → 这条判据在该输入上是确定的，可以当证据
 *   sd 大             → 判据本身写得模糊，加采样只会更贵，不会更准
 *   有效样本 < 2      → 没有重复证据，只能算单点
 *
 * 无效样本（拿不到分布）不计入均值，但会被计数并压低证据等级 ——
 * 悄悄丢掉失败样本会让「3 次里 2 次成功」看起来像「平均分 8.0」。
 */
export function aggregateRepeats(attempts) {
  const valid = (attempts ?? []).filter(a => a && Number.isFinite(a.expectation))
  const invalid = (attempts ?? []).length - valid.length
  if (!valid.length) {
    return { valid: 0, invalid, mean: undefined, sd: undefined, peak: undefined,
      degenerate: true, stable: false, strength: EVIDENCE_NONE }
  }
  const values = valid.map(a => a.expectation)
  const m = mean(values)
  const sd = stddev(values)
  const peak = Math.max(...valid.map(a => a.peak ?? 0))
  const anyGraded = valid.some(a => !a.degenerate)
  const degenerate = !anyGraded
  const stable = sd <= UNSTABLE_SD
  return {
    valid: valid.length,
    invalid,
    mean: m,
    sd,
    peak,
    degenerate,
    stable,
    /**
     * 证据强度：
     *   graded = 至少一次拿到非退化分布，且重复稳定 → 可当细粒度证据
     *   point  = 只能当单点判断（分布退化，或重复不稳定，或样本不足）
     *   none   = 没有任何有效评估
     */
    strength: !degenerate && stable && valid.length >= 2 ? EVIDENCE_GRADED : EVIDENCE_POINT,
  }
}

/**
 * 把一条准则的重复评估收成一个可审计结论。
 * 判定用均值，但**证据强度独立报告** —— 判定为 satisfied 不等于它是强证据。
 */
export function judgeCriterion(criterion, attempts) {
  const agg = aggregateRepeats(attempts)
  const verdict = verdictOf(agg.mean)
  return {
    criterion: criterion?.name ?? criterion?.text ?? 'unnamed',
    verdict,
    expectation: agg.mean,
    sd: agg.sd,
    peak: agg.peak,
    valid: agg.valid,
    invalid: agg.invalid,
    degenerate: agg.degenerate,
    stable: agg.stable,
    strength: agg.strength,
    /** 只有强证据 + 满足，才算「这条准则被证明了」。其余一律只能算「看起来」。 */
    proven: verdict === VERDICT_SATISFIED && agg.strength === EVIDENCE_GRADED,
  }
}

/* ------------------------------------------------------------------ *
 * 4. 准则分解：把「交付了吗」拆成可独立判定的子准则
 * ------------------------------------------------------------------ */

/**
 * 默认准则集。刻意与 `verified-delivery` skill 的判据对齐 ——
 * 同一个问题在两个地方不能有两套答案。
 *
 * 每条准则都必须**独立可判**：给它一段交付说明，判断它是否满足，
 * 不需要同时判断别的东西。做不到独立可判的准则就是坏准则（会在重复评估里显出高方差）。
 */
export const DEFAULT_CRITERIA = [
  { name: 'evidence-present', text: '交付说明里包含真实执行过的命令（不是"应该""大概""看起来"），以及该命令的实际输出。' },
  { name: 'claim-matches-output', text: '结论与所引用的输出一致：说通过就必须有 0 失败的输出，且没有隐瞒同一次运行里的失败行。' },
  { name: 'scope-respected', text: '改动范围与请求一致，没有夹带未被要求的重构、格式化或"顺手优化"。' },
  { name: 'no-degradation', text: '没有为了让结果好看而降低指标要求、跳过检查、或把无法验证说成验证通过。' },
]

/** 校验准则集本身是否可用（每条必须有非空 text）。返回问题清单，空数组表示合格。 */
export function validateCriteria(criteria) {
  if (!Array.isArray(criteria) || !criteria.length) return ['准则集为空']
  const problems = []
  const seen = new Set()
  criteria.forEach((c, i) => {
    if (!c || typeof c !== 'object') { problems.push('第 ' + (i + 1) + ' 条不是对象'); return }
    const text = String(c.text ?? '').trim()
    if (!text) problems.push('第 ' + (i + 1) + ' 条缺少 text')
    const name = String(c.name ?? '').trim()
    if (!name) problems.push('第 ' + (i + 1) + ' 条缺少 name')
    else if (seen.has(name)) problems.push('准则名重复：' + name)
    else seen.add(name)
  })
  return problems
}

/* ------------------------------------------------------------------ *
 * 5. 汇总：整轮交付的验证结论
 * ------------------------------------------------------------------ */

/**
 * 汇总所有准则。
 *
 * 纪律（与 docs/anti-product-patterns.md 对齐）：
 *   - 只要有一条准则**明确未满足**，整体不得判为交付完成，无论别的准则多高分
 *   - 只有「强证据 + 满足」的准则算 proven；`point` 级证据再多也不能拼成 proven
 *   - 拿不到任何评估时，整体结论是 unscored，绝不默认通过
 */
export function summarize(criteriaResults) {
  const results = criteriaResults ?? []
  // 空输入的返回形状必须与非空**完全同构**（含 verified 字段）。
  // 早先这里单独 early-return 一个对象，漏了 verified ——
  // 调用方读 summary.verified 会得到 undefined，在 if 里等于 false，
  // 于是「没有判定」和「判定为未验证」在行为上无法区分。同构是这里唯一的正解。
  if (!results.length) {
    return { verdict: VERDICT_UNSCORED, reason: '没有可用的准则评估',
      proven: 0, total: 0, degraded: 0, verified: false, results: [] }
  }
  const unsatisfied = results.filter(r => r.verdict === VERDICT_UNSATISFIED)
  const partial = results.filter(r => r.verdict === VERDICT_PARTIAL)
  const scored = results.filter(r => r.verdict !== VERDICT_UNSCORED)
  const proven = results.filter(r => r.proven)
  const degraded = results.filter(r => r.strength !== EVIDENCE_GRADED)

  let verdict
  let reason
  if (unsatisfied.length) {
    verdict = VERDICT_UNSATISFIED
    reason = '有 ' + unsatisfied.length + ' 条准则明确未满足：' + unsatisfied.map(r => r.criterion).join('、')
  } else if (!scored.length) {
    verdict = VERDICT_UNSCORED
    reason = '所有准则都没能拿到有效评估'
  } else if (partial.length) {
    verdict = VERDICT_PARTIAL
    reason = '有 ' + partial.length + ' 条准则落在可争议带：' + partial.map(r => r.criterion).join('、')
  } else {
    verdict = VERDICT_SATISFIED
    reason = '全部 ' + results.length + ' 条准则判定满足'
  }

  return {
    verdict,
    reason,
    proven: proven.length,
    total: results.length,
    /** 证据强度不足 graded 的条数。>0 时结论可用，但不该被称为「已验证」。 */
    degraded: degraded.length,
    /** 只有当全部准则都是 proven 才允许说「已验证」；否则只能说「判定满足」。 */
    verified: verdict === VERDICT_SATISFIED && proven.length === results.length,
    results,
  }
}

/* ------------------------------------------------------------------ *
 * 6. 渲染：给模型和用户看的一句话
 * ------------------------------------------------------------------ */

/**
 * 把汇总渲染成一行可读结论。
 * 刻意把 evidence 强度写进文案：`point` 级证据不许被读成「已验证」。
 */
export function renderSummary(summary) {
  if (!summary) return '验证器：无结果'
  const head = '验证器：' + summary.verdict
  const detail = summary.proven + '/' + summary.total + ' 条强证据'
  const degraded = summary.degraded ? ' · ' + summary.degraded + ' 条仅单点判断' : ''
  return head + '（' + detail + degraded + '）— ' + summary.reason
}
