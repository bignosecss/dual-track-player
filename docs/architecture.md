# Repository map

`dual-track-player` 是一个 pnpm workspace：一个零运行时依赖的内核包、一个脱敏 demo、一组设计文档。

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
apps/demo/                       Vite + React 脱敏 demo（合成素材；见该目录 README）
docs/design/kernel.md            内核设计依据（§1–§12，源码注释引用的编号）
docs/architecture.md             本文件：仓库地图
scripts/check-boundary.mjs       内核边界守卫
.agents/notes/                   决策记录（implemented / proposed / archived / rejected）
.agents/skills/                  pre-push-checks、code-review
```

## 数据流（一句话）

媒体元素 → `MediaGroup`（信号）→ `PlayerMachine`（状态迁移 + 事件）→ `PlayerSnapshot` → UI；UI 只 `dispatch(command)`。规则与理由见 [design/kernel.md](design/kernel.md)。

## 规则住在哪

| 想知道 | 看 |
| --- | --- |
| 字段级规格（类型） | `packages/player/src/types.ts` |
| 为什么这样分层、各条协议 | `docs/design/kernel.md` |
| 包的边界 / 导出面 / 命令 / 限制 | `packages/player/README.md` |
| 可断言的性质清单 | `packages/player/INVARIANTS.md` |
| 某次决策的理由与取舍 | `.agents/notes/` |
| 怎么跑检查 | `AGENTS.md`、`.agents/skills/pre-push-checks/SKILL.md` |
