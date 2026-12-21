# 2026-12-21 — Bootstrap: 从生产内核抽出公开项目

- 状态：implemented
- 范围：整个仓库

## Context

把一个私有生产项目里的播放器内核（`packages/player`，约 7.4k 行含测试）整理成可公开讲述的独立项目：能跑的库 + 脱敏 demo + 深度文章。需要一个从一开始就自带边界守卫、决策记录与 CI 的仓库骨架，而不是空目录起步。

## Decision

- 新仓库 `dual-track-player`（public，MIT），pnpm workspace：`packages/player` + `apps/demo` + `docs/`。
- 脚手架采用此前 `media-lab` 归档时留下的 `harness-template`：`AGENTS.md` 常驻规则、`.agents/notes` 决策记录、`pre-push-checks` / `code-review` skills、oxlint、严格 tsconfig、GitHub Actions CI。
- 内核以生产内核为骨架脱敏：包名 `dual-track-player`，三个导出面（core / react / testing）不变；注释里的内部 ADR 编号改写为 `docs/design/kernel.md §N` 的公开小节号（§1–§10 与原决策一一对应，§11–§12 为新增）。
- 边界守卫重写为 `scripts/check-boundary.mjs`：禁止应用别名 / 耦合依赖 / 逃出包目录的相对导入 / 运行时依赖 / 业务标识符；旧产品名在整个包内（含注释）都禁止出现（名单以 base64 编码内嵌，运行时解码，公开仓库不出现明文）。另有 `scripts/check-sanitize.mjs` 用同一份编码名单扫描全部非忽略文本文件（tracked 与未跟踪；`pnpm check:sanitize`，接入 `pnpm check` 与 CI），任何文件重新引入旧名都会被门禁拦下。

## Why

- 这份 harness 上一次已经证明能让一个暂停三周的项目在几分钟内被重新捡起来并讲清楚（见 `media-lab` 的归档说明）；直接复用比重新发明便宜。
- "内核保持业务无关"是这类项目最容易腐化的地方，必须由可执行的检查而不是口号来守。
- 把设计依据写成公开文档里的编号小节，源码注释就能继续引用规则而不泄露内部 ADR 编号。

## Given up

- 没有保留生产仓库里那份约 130 行的决策记录原文（含业务背景与落地记录）；只把与内核设计有关的决策与边界改写进 `docs/design/kernel.md`。业务侧的接入经验（宿主队列、预载、歌词等）留在产品仓库，不进公开项目。
- 没有引入发布构建（tsdown / 打包产物）：source-first 导出足够跑测试与 demo，发布构建等有真实需求再说。

## Verify

- `pnpm check`：lint + boundary + typecheck + 146 个测试（含 13 条 PBT 不变量场景）。
- `pnpm check:boundary`：内核无业务词、无应用依赖、无运行时依赖。
