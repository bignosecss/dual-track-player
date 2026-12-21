# Repository map

`dual-track-player` 是一个 pnpm workspace：一个零运行时依赖的内核包、一个脱敏 demo、一组设计文档、一篇深度文章与一张活架构图。

```
packages/player/                 headless 内核（包名 dual-track-player）
  src/core/derive.ts             纯派生：statusOf / volumeLevelOf / 分类 / 位置映射
  src/core/machine.ts            状态机：意图 + 离散状态（不存媒体真相）
  src/core/player.ts             createPlayer：信号 → 状态机 → 快照；命令 → group
  src/media/follower-sync.ts     纯函数 planFollowerSync：follower 何时该落位
  src/media/group.ts             主从媒体组：直接操作元素、读媒体真相、应用同步命令
  src/media/dom-adapter.ts       原生 <video>/<audio> 的 MediaAdapter
  src/media/dom-ports.ts         全屏 / 画中画端口
  src/policies/resume.ts         续播策略（存储在应用注入）
  src/policies/telemetry.ts      会话统计策略（传输在应用）
  src/react/                     React 绑定：Provider / MediaSlot / hooks（无 UI 组件）
  src/testing/                   FakeMediaAdapter + 不变量场景运行器
  INVARIANTS.md                  生成的 PBT 不变量清单（不要手改）
apps/demo/                       Vite + React 脱敏 demo（合成素材、调试面板、故障注入、e2e；见该目录 README）
  src/                           UI、PlayerItem、故障注入器、事件流、格式化与 Vitest 单测
  e2e/                           Playwright 真实 Chrome 用例（生产构建 + /dual-track-player/ 子路径）
  public/media/                  三个 ffmpeg 合成素材（60s 音频 / 8s 循环视觉 / 20s 剪辑版）
  scripts/                       generate-media.sh + CoreText 帧渲染器
docs/design/kernel.md            内核设计依据（§1–§12，源码注释引用的编号）
docs/architecture.md             本文件：仓库地图
docs/articles/                   深度文章《双轨播放：当完整音频是主时钟，视频怎么跟》+ 配图
docs/architecture/               活架构图：等距绘制、10 s 循环、交互页、门禁与导出（见该目录 README）
scripts/check-boundary.mjs       内核边界守卫
scripts/check-sanitize.mjs       全仓脱敏守卫（旧名以编码内嵌，扫描所有非忽略文本文件）
.agents/notes/                   决策记录（implemented / proposed / archived / rejected）
.agents/skills/                  pre-push-checks、code-review
```

## 数据流（一句话）

媒体元素 → `MediaGroup`（信号）→ `PlayerMachine`（状态迁移 + 事件）→ `PlayerSnapshot` → UI；UI 只 `dispatch(command)`。规则与理由见 [design/kernel.md](design/kernel.md)。

## 规则住在哪

| 想知道 | 看 |
| --- | --- |
| 为什么这样设计、事故复盘与验证边界（叙事版） | `docs/articles/dual-track-playback.md` |
| demo 契约：素材、故障注入、testid、e2e | `apps/demo/README.md` |
| 活架构图：部件→模块映射、节拍、重现命令 | `docs/architecture/README.md` |
| 字段级规格（类型） | `packages/player/src/types.ts` |
| 为什么这样分层、各条协议 | `docs/design/kernel.md` |
| 包的边界 / 导出面 / 命令 / 限制 | `packages/player/README.md` |
| 可断言的性质清单 | `packages/player/INVARIANTS.md` |
| 某次决策的理由与取舍 | `.agents/notes/` |
| 怎么跑检查 | `AGENTS.md`、`.agents/skills/pre-push-checks/SKILL.md` |
