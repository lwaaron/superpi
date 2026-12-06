/**
 * `extensions/superpi-verifier.mjs` 的门禁。
 *
 * 为什么这套门禁必须存在：该模块唯一的产出是「判定 + 证据强度」。
 * 它一旦把退化分布算成强证据，整个验证链路就会输出**看起来专业、实际无信息**的结论 ——
 * 这是 docs/anti-product-patterns.md 里 D1 类失真（报表与实际不符）。
 * 所以这里断言的不是「函数能跑」，而是**它会不会说谎**。
 *
 * 全部离线：不起 pi、不打 LLM、不读盘。fixture 用的是实测抓下来的真实返回体形状
 * （`lanjingyu/deepseek-v4.1-flash-1017`，2026-12-06）。
 */
import {
  extractScoreDistribution, expectationOf, verdictOf, aggregateRepeats,
  judgeCriterion, summarize, renderSummary, validateCriteria, logprobFields, digitOf,
  DEFAULT_CRITERIA, DEGENERATE_PEAK, UNSTABLE_SD, SATISFIED_AT, UNSATISFIED_AT,
  VERDICT_SATISFIED, VERDICT_UNSATISFIED, VERDICT_PARTIAL, VERDICT_UNSCORED,
  EVIDENCE_GRADED, EVIDENCE_POINT, EVIDENCE_NONE,
} from '../extensions/superpi-verifier.mjs'

let pass = 0
const failures = []
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (ok) pass += 1
  else failures.push(name + '｜期望 ' + JSON.stringify(expected) + '｜实际 ' + JSON.stringify(actual))
}
function truthy(name, value) {
  if (value) pass += 1
  else failures.push(name + '｜期望为真｜实际 ' + JSON.stringify(value))
}
function falsy(name, value) {
  if (!value) pass += 1
  else failures.push(name + '｜期望为假｜实际 ' + JSON.stringify(value))
}

const body = logprobs => ({ choices: [{ message: { content: '7' }, logprobs }] })

// 实测样本 A：正文即评分，模型极自信（真实 logprob 值）
const SAMPLE_CONTENT = {
  content: [{ token: '7', logprob: -0.00038890427, top_logprobs: [
    { token: '7', logprob: -0.00038890427 }, { token: '6', logprob: -8.6 },
    { token: '8', logprob: -9.4 }, { token: '5', logprob: -14.0 },
  ] }],
}

// 实测样本 B：推理模型把概率挂在 reasoning_content，结论数字在末尾
const SAMPLE_REASONING = {
  reasoning_content: [
    { token: 'We', logprob: -0.0000058, top_logprobs: [{ token: 'We', logprob: -0.0000058 }, { token: 'The', logprob: -15.09 }] },
    { token: '2', logprob: -0.199, top_logprobs: [
      { token: '2', logprob: -0.199 }, { token: '3', logprob: -1.714 }, { token: '1', logprob: -9.9 },
    ] },
  ],
}

// ── 1. 字段发现 ────────────────────────────────────────────────────
check('content 单字段', logprobFields(body(SAMPLE_CONTENT)), ['content'])
check('reasoning_content 单字段', logprobFields(body(SAMPLE_REASONING)), ['reasoning_content'])
check('null → 空', logprobFields(body(null)), [])
check('无 choices → 空', logprobFields({}), [])
check('无 logprobs 键 → 空', logprobFields(body(undefined)), [])

// ── 2. 提取评分分布 ────────────────────────────────────────────────
const distA = extractScoreDistribution(body(SAMPLE_CONTENT))
truthy('content 形态能取到', distA)
check('取到 7', distA?.token, '7')
check('候选数 4', distA?.distribution?.length, 4)
truthy('概率归一', distA ? Math.abs(distA.distribution.reduce((s, c) => s + c.p, 0) - 1) < 1e-9 : false)

const distB = extractScoreDistribution(body(SAMPLE_REASONING))
truthy('reasoning_content 形态能取到', distB)
check('取到 2', distB?.token, '2')
check('字段来源 reasoning_content', distB?.field, 'reasoning_content')

check('无 logprobs → undefined', extractScoreDistribution(body(undefined)), undefined)
check('空对象 → undefined', extractScoreDistribution({}), undefined)

// 反例：数字被文字包裹，不许当评分（否则「2 个失败」会被读成打了 2 分）
const embedded = { content: [{ token: '2 个失败', logprob: -0.1,
  top_logprobs: [{ token: '2 个失败', logprob: -0.1 }, { token: '3', logprob: -2 }] }] }
check('"2 个失败" 不是评分', extractScoreDistribution(body(embedded)), undefined)

// 反例：只有单候选，没有分布
check('无候选分布 → undefined',
  extractScoreDistribution(body({ content: [{ token: '7', logprob: -0.1 }] })), undefined)

// 反例：多位数字（10）不许被截成 1 或 0
const twoDigit = { content: [{ token: '10', logprob: -0.1,
  top_logprobs: [{ token: '10', logprob: -0.1 }, { token: '9', logprob: -3 }] }] }
check('"10" 不是 0-9 评分', extractScoreDistribution(body(twoDigit)), undefined)

// ── 2b. 评分 token 的解析：digitOf ────────────────────────────────
// 提示词约定以 `SCORE=<digit>` 收尾，解析必须认这个格式，
// 否则新提示词下永远抽不到分数（实测踩过：content 是 "9" 却报「无分布」）。
check('纯数字 7', digitOf('7'), 7)
check('带空格 " 7"', digitOf(' 7'), 7)
check('SCORE=7', digitOf('SCORE=7'), 7)
check('score=7 小写', digitOf('score=7'), 7)
check('冒号前缀 :7', digitOf(':7'), 7)
check('中文冒号 ：7', digitOf('：7'), 7)
check('SCORE=7 带尾空格', digitOf('SCORE=7 '), 7)
check('两位数 10 不认', digitOf('10'), undefined)
check('SCORE=10 越界不认（绝不截断成 1 或 0）', digitOf('SCORE=10'), undefined)
check('SCORE=99 越界不认', digitOf('SCORE=99'), undefined)
check('锚点说明里的 0 不认', digitOf('0 = the criterion is contradicted'), undefined)
check('普通文字不认', digitOf('nine'), undefined)
check('空串不认', digitOf(''), undefined)
check('null 不认', digitOf(null), undefined)
check('SCORE= 后无数字不认', digitOf('SCORE='), undefined)

// 抽取端到端：SCORE= 形态必须能取到
const scoredBody = {
  content: [
    { token: 'The', logprob: -0.2, top_logprobs: [{ token: 'The', logprob: -0.2 }, { token: 'This', logprob: -2 }] },
    { token: 'SCORE=7', logprob: -0.01, top_logprobs: [
      { token: 'SCORE=7', logprob: -0.01 }, { token: 'SCORE=6', logprob: -4.6 }, { token: 'SCORE=8', logprob: -5.2 },
    ] },
  ],
}
const scoredExtract = extractScoreDistribution(body(scoredBody))
truthy('SCORE= 形态能抽到', scoredExtract)
check('抽到 7', scoredExtract?.token, 'SCORE=7')
check('候选是 7/6/8', scoredExtract?.distribution.map(d => d.digit).sort((a, b) => a - b), [6, 7, 8])

// ── 3. 期望打分 ────────────────────────────────────────────────────
// 断言一律走可选链并显式判空：门禁自己不许因为被测函数返回 undefined 就崩掉。
// 崩掉虽然也红，但会盖住「到底是哪条断言失败」，让人分不清是代码错了还是测试错了。
const expA = distA ? expectationOf(distA.distribution) : undefined
truthy('A 能算期望', expA)
truthy('A 期望≈7', expA ? Math.abs(expA.expectation - 7) < 0.01 : false)
check('A 判退化（峰值>阈值）', expA?.degenerate, true)
check('A argmax=7', expA?.argmax, 7)

const expB = distB ? expectationOf(distB.distribution) : undefined
truthy('B 能算期望', expB)
truthy('B 期望在 2~3 之间', expB ? expB.expectation > 2 && expB.expectation < 3 : false)
check('B 未退化', expB?.degenerate, false)
truthy('B 峰值低于阈值', expB ? expB.peak < DEGENERATE_PEAK : false)

// 手算对照：期望值必须可复现，不是拍脑袋
const p2 = Math.exp(-0.199) / (Math.exp(-0.199) + Math.exp(-1.714))
const manual = expectationOf([{ digit: 2, p: Math.exp(-0.199) }, { digit: 3, p: Math.exp(-1.714) }])
truthy('手算期望一致', Math.abs(manual.expectation - (2 * p2 + 3 * (1 - p2))) < 1e-9)

check('空分布 → undefined', expectationOf([]), undefined)
check('null → undefined', expectationOf(null), undefined)
check('全零 → undefined', expectationOf([{ digit: 2, p: 0 }, { digit: 3, p: 0 }]), undefined)
check('负数概率不崩', expectationOf([{ digit: 2, p: -1 }, { digit: 3, p: 2 }])?.argmax, 3)

// ── 4. 三态判定 ────────────────────────────────────────────────────
// 阈值由实测校准得出（见模型层注释里的三档分布），不是刻度比例。
// 断言点取「分离带两侧」，确保换阈值时这条门禁会立刻提醒重新校准。
check('8 satisfied', verdictOf(8), VERDICT_SATISFIED)
check('3 satisfied（实测应高最低分）', verdictOf(3), VERDICT_SATISFIED)
check('0 unsatisfied', verdictOf(0), VERDICT_UNSATISFIED)
check('1 unsatisfied（实测应中最高分）', verdictOf(1), VERDICT_UNSATISFIED)
check('2 partial（分离带内）', verdictOf(2), VERDICT_PARTIAL)
check('undefined unscored', verdictOf(undefined), VERDICT_UNSCORED)
check('NaN unscored', verdictOf(NaN), VERDICT_UNSCORED)
check('边界 SATISFIED_AT 本身算 satisfied', verdictOf(SATISFIED_AT), VERDICT_SATISFIED)
check('边界 UNSATISFIED_AT 本身算 unsatisfied', verdictOf(UNSATISFIED_AT), VERDICT_UNSATISFIED)
check('SATISFIED_AT 高于 UNSATISFIED_AT', SATISFIED_AT > UNSATISFIED_AT, true)

// ── 5. 重复评估：方差是信息 ────────────────────────────────────────
const stable = aggregateRepeats([
  { expectation: 8.2, peak: 0.81, degenerate: false },
  { expectation: 8.4, peak: 0.79, degenerate: false },
  { expectation: 8.1, peak: 0.83, degenerate: false },
])
check('稳定+非退化 graded', stable.strength, EVIDENCE_GRADED)
truthy('sd 低于阈值', stable.sd < UNSTABLE_SD)

check('方差大 → point', aggregateRepeats([
  { expectation: 2, peak: 0.6, degenerate: false },
  { expectation: 8, peak: 0.6, degenerate: false },
  { expectation: 5, peak: 0.6, degenerate: false },
]).strength, EVIDENCE_POINT)

check('全退化 → point', aggregateRepeats([
  { expectation: 9, peak: 1, degenerate: true },
  { expectation: 9, peak: 1, degenerate: true },
]).strength, EVIDENCE_POINT)

check('单样本 → point', aggregateRepeats([{ expectation: 8, peak: 0.5, degenerate: false }]).strength, EVIDENCE_POINT)
check('无样本 → none', aggregateRepeats([]).strength, EVIDENCE_NONE)
check('无样本均值 undefined', aggregateRepeats([]).mean, undefined)

// 失败样本必须被计数，不能被悄悄丢掉（否则「3 次里 2 次成功」会看起来像平均 8.0）
const mixed = aggregateRepeats([
  { expectation: 8, peak: 0.5, degenerate: false },
  { expectation: 8.2, peak: 0.5, degenerate: false },
  undefined,
  { peak: 1, degenerate: true },
])
check('2 条有效', mixed.valid, 2)
check('2 条无效被计数', mixed.invalid, 2)

// 中位数口径：评分是序数，算术平均会被单次离群拉偏。
// 实测依据：同一材料同一准则出现过 5/9/5/9 这样的漂移，算术平均 7、中位数 5。
// 5 更接近众数，也更抗离群 —— 这是选序数中心而不是均值的理由。
const skew = aggregateRepeats([
  { expectation: 5, peak: 0.9, degenerate: false },
  { expectation: 9, peak: 0.9, degenerate: false },
  { expectation: 5, peak: 0.9, degenerate: false },
  { expectation: 9, peak: 0.9, degenerate: false },
])
check('中位数抗离群（5/9/5/9 → 5）', skew.median, 5)
check('median 同时暴露在 mean 字段', skew.mean, 5)
truthy('标准差如实反映漂移', skew.sd > 1)
check('漂移大 → 只能算 point', skew.strength, EVIDENCE_POINT)

const odd = aggregateRepeats([
  { expectation: 3, peak: 0.9, degenerate: false },
  { expectation: 7, peak: 0.9, degenerate: false },
  { expectation: 5, peak: 0.9, degenerate: false },
])
check('奇数个取正中', odd.median, 5)

const even = aggregateRepeats([
  { expectation: 4, peak: 0.9, degenerate: false },
  { expectation: 6, peak: 0.9, degenerate: false },
])
check('偶数个取低中位数（4/6 → 4，保守）', even.median, 4)

// ── 6. 单条准则：满分但退化，不许算 proven ────────────────────────
const strongCriteria = judgeCriterion({ name: 'c', text: 't' }, [
  { expectation: 8.2, peak: 0.8, degenerate: false },
  { expectation: 8.5, peak: 0.8, degenerate: false },
])
check('强证据+满足 proven', strongCriteria.proven, true)
check('verdict satisfied', strongCriteria.verdict, VERDICT_SATISFIED)

const fullButDegenerate = judgeCriterion({ name: 'c', text: 't' }, [
  { expectation: 9, peak: 1, degenerate: true },
  { expectation: 9, peak: 1, degenerate: true },
])
check('退化即使满分不 proven', fullButDegenerate.proven, false)
check('但判定仍 satisfied', fullButDegenerate.verdict, VERDICT_SATISFIED)
check('证据只有 point', fullButDegenerate.strength, EVIDENCE_POINT)

const weak = judgeCriterion({ name: 'c', text: 't' }, [
  // 校准后 UNSATISFIED_AT = 1.0；这里取实测「应低」档的真实分值（全 0）。
  { expectation: 0, peak: 0.8, degenerate: false },
  { expectation: 0.4, peak: 0.8, degenerate: false },
])
check('不满足', weak.verdict, VERDICT_UNSATISFIED)
falsy('不满足不 proven', weak.proven)

check('准则名回填', judgeCriterion({ name: 'scope', text: 'x' }, []).criterion, 'scope')
check('缺名不崩', judgeCriterion({ text: 'x' }, []).criterion, 'x')
check('全缺兜底', judgeCriterion({}, []).criterion, 'unnamed')

// ── 7. 汇总：一条不满足就整体不过 ─────────────────────────────────
const sMix = summarize([strongCriteria, weak])
check('高分不能盖过未满足', sMix.verdict, VERDICT_UNSATISFIED)
falsy('不算 verified', sMix.verified)

const sGood = summarize([
  { ...strongCriteria, criterion: 'a' },
  { ...strongCriteria, criterion: 'b' },
])
check('全强证据 verified', sGood.verdict, VERDICT_SATISFIED)
check('verified 真', sGood.verified, true)

const sEmpty = summarize([])
check('空 → unscored', sEmpty.verdict, VERDICT_UNSCORED)
check('空 → verified 为 false（不是 undefined）', sEmpty.verified, false)

const sPartial = summarize([{ ...strongCriteria, verdict: VERDICT_PARTIAL, proven: false }])
check('可争议带 → partial', sPartial.verdict, VERDICT_PARTIAL)
falsy('partial 不算 verified', sPartial.verified)

const sDeg = summarize([fullButDegenerate])
check('退化：satisfied 但非 verified', sDeg.verified, false)
check('degraded 计数', sDeg.degraded, 1)

// 结构同构：非空与空返回的键集必须一致（早先这里漏了 verified 字段）
const keysEmpty = Object.keys(summarize([])).sort()
const keysFull = Object.keys(summarize([strongCriteria])).sort()
check('空与非空返回同构', keysEmpty, keysFull)

// ── 8. 渲染不许把 point 读成已验证 ────────────────────────────────
const textDeg = renderSummary(sDeg)
truthy('文案标"单点判断"', textDeg.includes('单点判断'))
falsy('文案不写"已验证"', textDeg.includes('已验证'))
check('空摘要不崩', renderSummary(undefined), '验证器：无结果')

// ── 9. 准则集校验 ─────────────────────────────────────────────────
check('默认准则集合法', validateCriteria(DEFAULT_CRITERIA), [])
truthy('默认准则数≥3', DEFAULT_CRITERIA.length >= 3)
truthy('默认准则含证据条', DEFAULT_CRITERIA.some(c => c.name === 'evidence-present'))
truthy('空集被拒', validateCriteria([]).length > 0)
truthy('null 被拒', validateCriteria(null).length > 0)
truthy('缺 text 被拒', validateCriteria([{ name: 'x' }]).length > 0)
truthy('缺 name 被拒', validateCriteria([{ text: 'x' }]).length > 0)
truthy('重名被拒', validateCriteria([{ name: 'x', text: 'a' }, { name: 'x', text: 'b' }]).length > 0)

// ── 10. 端到端：真实样本走完全链路 ────────────────────────────────
const e2eDist = extractScoreDistribution(body(SAMPLE_REASONING))
const e2e = e2eDist ? expectationOf(e2eDist.distribution) : undefined
truthy('端到端能取到分布', e2eDist)
truthy('端到端能算期望', e2e)
const e2eJudge = judgeCriterion({ name: 'e2e', text: 'e2e' }, e2e ? [e2e, e2e, e2e] : [])
truthy('端到端出结论', summarize([e2eJudge]).verdict)
check('同分布三次稳定', e2eJudge.stable, true)
truthy('端到端期望仍非整数', e2e ? Math.abs(e2e.expectation - Math.round(e2e.expectation)) > 1e-6 : false)

if (failures.length) {
  for (const failure of failures) console.error('  FAIL ' + failure)
  console.error('\n' + pass + ' 通过 · ' + failures.length + ' 失败')
  process.exit(1)
}
// 门禁规模解析器只认这一种行格式（`PASS (N checks)` 独占一行），
// 前缀任何文字都会让 gate-inventory 判成「没有规模」，进而红。
console.log('PASS (' + pass + ' checks)')
