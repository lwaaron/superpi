# 八项借鉴落地的全维度验收标准（0.68.0 起）

> 本文是**标准**，先于代码存在。它定义「八项借鉴按当前架构加进来」做完是什么，
> 以及怎么独立复算。
> 对应任务：2026-12-17「minimax-code 执行逻辑调研 → 8 项可取之处落地」。
> 唯一账本：`docs/parity.md`；唯一门禁层：`test/parity.mjs` + `test/gate-inventory.json`。

## 0. 边界与前提

- pi 已停止从上游升级（用户 2026-12-17 确认），本仓库对 pi 是二次开发，不再跟踪 pi 基线。
- 八项来自 `docs/acceptance-eight-borrowings.md` 建立时的调研结论（见项目记忆
  2026-12-17「调研：minimax-code 的执行逻辑」），只取**执行逻辑**，不取产品形态。
- 一项只有满足「当前架构有落点、纯净利、不补丁/不兼容/不兜底/不降级/不冗余」才落地；
  否则如实登记为「已具备」或「无落点」，不硬加。

## 1. 八项逐项判据（L1–L12）

| 编号 | 项 | 判据（可机械复核） | 它要拦住的失效形态 | 复核方式 | 通过标准 |
| --- | --- | --- | --- | --- | --- |
| L1 | ① thinking-prefix-binding | 新模块 `extensions/superpi-model-capabilities.mjs` 导出 `hasThinkingPrefixBinding(model)`；显式 `model.thinkingPrefixBinding` 优先；否则按规范化 id 命中官方列表（fable-5-2 / mythos-5-2 / fable-5-1 / mythos-5-1 / opus-5-5 / sonnet-5-5 / haiku-5-5） | 把「哪些模型跑 prefix check」散写成 if 判断；漏掉 Bedrock/网关前缀的 id | `node test/model-capabilities.mjs` | 官方列表逐条为真、非列表模型为假、显式声明覆盖推断 |
| L2 | ① 裁剪策略 | `planContextWindow(messages, { thinkingPrefixBinding: true })`：不超预算时**不做** images 占位（不无谓摧毁 thinking）；发生裁剪时对「第一个被改动消息及其之后」的每条消息执行 `dropThinking`；`stats.prefixCheckThinkingDropped` 记录条数 | 改前缀却保留失效 thinking → 官方：可能 400；或对 prefix-check 模型仍无条件占位图片 | `node test/context-guard.mjs` 的 prefix 段 | 不超预算零改动；超预算时改动点之前的 thinking 保留、之后全部移除；计数正确 |
| L3 | ① 接线 | `superpi-context-guard.ts` 的 `context` 事件把 `hasThinkingPrefixBinding(ctx?.model)` 传给 `planContextWindow` | 模型能力算出来了却没接进裁剪 | `node test/context-guard.mjs` 的真扩展层 | 假 pi 喂 prefix-check 模型 + 超预算 → 裁剪后无残留 thinking |
| L4 | ② runaway-guard | 新模块 `extensions/superpi-runaway-guard.mjs` 纯函数：六信号（exact_action_repeat / polling_repeat / exact_result_repeat / same_error_family / unchanged_progress_repeat / abab_action_cycle）；观测阈值 2、提醒阈值默认 3；跨阈值**只提醒一次**；轮询且游标前进算真进展（重置计数） | 把「轮询」误判成「打转」；或每步都提醒（唠叨） | `node test/runaway-guard.mjs` | 六信号各自命中一次；游标前进不触发；重复步不重复提醒 |
| L5 | ② 接线 | 新扩展 `extensions/superpi-runaway-guard.ts`：`tool_result` 观测；`context` 在末尾追加 `<system-reminder>`（append-only，不改已有前缀）；`turn_end` / `session_*` 重置 | 扩展装了但事件没接上（本项目历史反复出现的失败模式） | `node test/runaway-guard.mjs` 的真扩展层 | 假 pi 喂重复工具调用 → 下一次 `context` 的 messages 末尾出现提醒，且原有消息引用未变 |
| L6 | ③ checkpoint 语义 | `DEFAULT_HYGIENE_TEXT` 含三条：保留可复制的命令与真成功过的请求形态、记录试过并失败的路、计划/待办状态不进摘要 | 压缩后只剩叙述、下一个会话重复踩坑 | `node test/context-guard.mjs` 的 hygiene 段 | 三条文案都在，且 `renderHygieneBlock` 返回包含它们 |
| L7 | ④ 提醒退避 | 提醒阈值在每次提醒后按倍数拉长（默认 ×2，封顶），同一次 episode 不重复提醒 | 提醒变成每步一次的噪音 | `node test/runaway-guard.mjs` | 连续触发 3 个阈值窗口，间隔单调变长且封顶 |
| L8 | ⑤ 提示动态装配 | 已具备：`systemPromptOptions.sections` 注入 + pi 的 append-only `{role:"system"}` 增量（AGENTS.md §5.0.3）。本项**不改代码**，只登记判据 | 为了「借鉴」而把已经正确的事再包一层 | 读 AGENTS.md §5.0.3 + `test/context-guard.mjs` 既有 hygiene/meter 断言 | 既有断言仍绿 |
| L9 | ⑥ 权限两层注册表 | **无落点**：SuperPi 无权限引擎，工具 approval 归 pi；硬加会与 pi 重复。登记在本文 §2，不写代码 | 在无落点的架构上硬造一个新系统 | 读本文 §2 + `grep -rniE "permission\|approval" extensions/ index.js src/` 零命中 | 零命中保持 |
| L10 | ⑦ 工具事实结构化 | 已具备：`tool_result` 保留 `structuredContent`（`superpi-context-guard.ts` 的 `limitImagesForWrite` 返回时显式带回）；`turn_end` 的 `projectCompletedWrites` 把成功 write/edit 转成证据文本。本项**不改代码** | 解析装饰后的文本还原事实 | 既有 `test/context-guard.mjs` 断言 | 既有断言仍绿 |
| L11 | ⑧ 可观测性 | guard 日志每条含 `assemblyFingerprint`（`systemPrompt` + `tools` 的 sha256 前 16 位，排除消息历史）；`before_agent_start` 计算、`context` 落日志；只读观测，不进入请求 | 装配抖动（system/tools 变化）无法诊断，cache 击穿无迹可查 | `node test/context-guard.mjs` 的 fingerprint 段 | 同装配两次请求指纹相同；改 system/tools 后指纹变化；日志行含该字段 |
| L12 | 纯净利（全局） | 八项落地后：既有门禁全部仍绿且规模不降；`npm test` 退出码 0；未引入「兼容/兜底/降级」分支；未新增对 pi 内部文件的依赖 | 以借鉴之名降级既有能力 | `npm test` + `node test/gate-inventory.mjs --print` | 退出码 0；所有登记门禁实测 ≥ 登记 |

## 2. 无落点与已具备的登记（不写代码，留判据）

| 项 | 结论 | 判据 | 失效条件 |
| --- | --- | --- | --- |
| ⑤ 提示动态装配 | 已具备 | AGENTS.md §5.0.3：pi 的 sections diff 以 append-only `{role:"system"}` 追加；`applyHygieneToOptions` / `applyMeterToOptions` 已在用 | 有人把动态内容改成整份重放 systemPrompt |
| ⑥ 权限两层注册表 | 无落点 | `grep -rniE "permission\|approval\|ask_policy\|allowlist" extensions/ index.js src/` 零命中；工具 approval 由 pi 的扩展 UI 承担（`pendingUi`） | 未来若引入权限引擎，再按两层注册表设计 |
| ⑦ 工具事实结构化 | 已具备 | `limitImagesForWrite` 保留 `structuredContent`；`projectCompletedWrites` 产出证据文本 | 有人改成解析装饰文本 |

## 3. 端到端验收步骤（E2E-01 ~ E2E-06）

| 编号 | 步骤 | 通过判据 |
| --- | --- | --- |
| E2E-01 | 对 prefix-check 模型（如 `claude-opus-5-5`）在超预算会话上跑 `planContextWindow` | 不超预算时零改动；超预算时改动点之后无 thinking、之前保留 |
| E2E-02 | 对非 prefix-check 模型（如 `gpt-4o`）跑同一会话 | 行为与改造前逐字节一致（images 仍无条件、thinking 仍最后才动） |
| E2E-03 | 用假 pi 加载 `superpi-runaway-guard.ts`，连续喂同一 tool 调用 3 次 | 第 3 次后下一次 `context` 末尾出现 `<system-reminder>`；原消息引用未变 |
| E2E-04 | 继续喂第 4~6 次 | 不重复提醒（退避）；阈值拉长 |
| E2E-05 | 喂「轮询 + 游标前进」序列 | 不提醒（真进展） |
| E2E-06 | `npm test` | 退出码 0；`gate-inventory --print` 所有门禁实测 ≥ 登记 |
