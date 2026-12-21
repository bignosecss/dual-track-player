# 2026-12-21 — 把 follower 同步规则（canplay no-op + settling 守卫）合入内核

- 状态：implemented
- 范围：`packages/player/src/media/`

## Context

生产内核里的 follower 同步只有"恢复对表"：master / follower 的 `playing` 恢复帧上，偏差 ≥ 0.15s 就重新落位。后来的完整版稳定性修复（`c23ebbc`）发现了两类真实故障，并沉淀成一版更严谨的纯函数规则：

1. **canplay 寻址风暴**：在 follower 的 `canplay` 里对齐会发起下一次 seek，下一次 seek 又送来下一个 `canplay` —— 无限寻址循环，画面冻住而主时钟继续走。
2. **慢 seek 的自我重武装**：输运层自己下的 seek 在未缓冲时姗姗来迟，恢复后的第一帧 `playing` 上若立刻按 0.15s 阈值对表，会再发起一次 seek —— 被动对表变成周期性的对齐循环。

## Decision

- 新增纯模块 `src/media/follower-sync.ts`：`planFollowerSync(trigger, snapshot)` 与原实现逐条一致（`start` / `follower-playing` / `seek` / `follower-loadedmetadata` / `follower-canplay`；同点 0.05s、被动 0.15s、settling 抑制、循环最短距离、非有限输入不出 NaN）。
- `MediaGroup` 的 follower 同步改为调用它，并补两个状态：`followerSettling`、`followerStalledSinceSeek`。
  - 输运层每次写 follower 位置（`seek` / `applyPendingPosition` / `previewSeek` / 同步命令落位）都置 settling；
  - follower 的 `seeked` 在未观察到卡顿时立即释放；`waiting` / `stalled` 后守卫保持到下一个 `playing` 帧，该帧跳过被动对表；
  - load / pause / ended / error / `emptied` / 换源时复位；`group.followerSettling` 进快照健康度。
- `follower-canplay` 永不对齐；仅在 master 在播、follower 已启动却停着时重试 `play()`（不 seek）。follower 的 `error` 清掉 follower 生命周期、保持非致命。
- 主时钟 `loadedmetadata` / `seeked` 触发 `syncFollower("seek")`，follower `loadedmetadata` 触发一次强制对齐。
- 测试：移植 10 条 fast-check 属性测试；`group.test.ts` 新增 4 条行为回归（canplay 不对齐、canplay 只重试 play、缓冲内 seeked 释放、卡顿 seek 等恢复帧）；`player.test.ts` 断言快照暴露 `followerSettling`；不变量注册表新增 `follower-canplay-noop` 与 `follower-seek-settling`（场景运行器新增独立的 `canplay` 动作）。
- `FakeMediaAdapter` 新增 `advance(time)`：模拟播放自然前进**不进入 seeking**（被动对表以 follower 不在 seeking 中为前提，直接写 `currentTime` 会把它标成 seeking）。

## Why

- 规则放进纯函数：同一套决策同时被 `MediaGroup` 与独立属性测试消费，测试的期望值用独立公式计算（不复述实现）。
- 守卫状态放在 `MediaGroup`：它本来就是唯一操作元素、唯一知道"这次 seek 是谁下的"的地方；不放状态机（那是意图与离散状态），也不进快照主状态。
- settling 放进 `group` 健康度而不是顶层标志：它是调试 / 监控信号，不是 UI 必须的状态。

## Given up

- 没有实现 `syncMode: "continuous"`（drift 阈值 + playbackRate 微调）：现有 loop 装饰轨不需要，等有等长长视频源时再按 design §5 做。
- 内核包自身不引入 Playwright：真实 Chrome 的 e2e 在 `apps/demo/e2e/demo.spec.ts`（M5，见 `2026-12-21-sanitized-demo.md`），覆盖无 seek storm、卡顿恢复与变体切换等关键用户流；本规则的 settling 抑制路径仍由属性测试、组级回归与 `follower-seek-settling` 不变量直接钉住。
- follower 的非循环轨（`loop: false`）仍走 `planFollowerSync` 里写死的循环取模（与生产实现一致）；需要非循环 follower 时再加开关，当前不做。

## Verify

- `pnpm test`：146 个测试全绿（含 `follower-sync.property.test.ts` 10 条属性、不变量场景 200 轮随机 + 固定场景）。
- `pnpm typecheck && pnpm lint && pnpm check:boundary`。
