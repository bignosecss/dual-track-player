# dual-track-player demo

`apps/demo` 是 [dual-track-player](../../packages/player/README.md) 的脱敏公开 demo：Vite + React 19 + TypeScript + 纯 CSS，中文工作台界面，无 UI 库、无运行时外部资源、无网络字体；音视频素材全部由脚本合成。在线版本部署在 <https://bignosecss.github.io/dual-track-player/>。

## 它能证明什么

- **完整版（`complete`）**：60s 合成音频是 master，8s 静音循环视频是 follower。画面烧录 `LOOP ss.ss / FRAME n / 240`、进度条与色块，可以肉眼对照音频时间观察 `drift`，同时证明 follower 同步不会陷入 seek storm（见 [docs/design/kernel.md §5](../../docs/design/kernel.md)）。
- **剪辑版（`edited`）**：单个 20s 视频同时提供画面、声音与时间轴；切换变体就是一次 master 选举，`master` 从 `audio` 变为 `visual`、`follower` 清空（见 [docs/design/kernel.md §7](../../docs/design/kernel.md)）。
- **调试面板与事件流**：实时展示 `PlayerSnapshot` 与 `PlayerGroupHealth` 的关键字段，并把 `subscribeEvents` 的事件逐条落到事件流。
- **模拟卡顿恢复**：分别冻结 follower（画面）或 master（声音），观察 `buffering` / `followerBuffering` 与 `drift` 如何变化、恢复后如何对表；注入期间暂停后，恢复计时不会把被冻结的元素偷偷拉起。
- **拖动预览**：进度条指针拖动走内核的 `scrubStart / scrubTo / scrubEnd` 三段式，一次手势只产生一对 `seeking` / `seeked`。
- **可访问与响应式**：键盘可操作、`:focus-visible` 明显、按钮有可访问名称、375px 视口无横向滚动。
- **真实 Chrome e2e**：Playwright 针对生产构建在 `/dual-track-player/` 子路径下锁定以上行为（见下文「e2e」）。

## 快速开始

```sh
pnpm install
pnpm dev:demo            # http://127.0.0.1:5173/dual-track-player/
pnpm build:demo          # 生产构建 -> apps/demo/dist
pnpm --filter demo preview --port 4174 --strictPort
                         # http://127.0.0.1:4174/dual-track-player/
pnpm test:e2e            # build + Playwright（真实 Google Chrome）
pnpm media:demo          # 重新生成合成素材（见下）
```

`vite.config.ts` 固定 `base: "/dual-track-player/"`，dev、preview 与生产构建都在该子路径下服务；所有素材 URL 由 `import.meta.env.BASE_URL` 拼接，不写死 `/media/...`。播放器以 `autoPlay: false` 初始化，避免首屏 `blocked` 噪声。

## 素材与再生成

三个已入库的合成素材位于 `apps/demo/public/media/`：

| 文件 | 时长 | 编码与画面 | 用途 |
| --- | --- | --- | --- |
| `complete-audio.m4a` | 60.0s | AAC-LC 48 kHz 双声道，逐秒提示音与节拍 | 完整版 master 音频 |
| `visual-loop.mp4` | 8.0s | H.264 High yuv420p 640×360 30fps，无音轨，`+faststart` | 完整版 follower 循环视觉，烧录 `LOOP` / `FRAME` / 进度条 |
| `edited.mp4` | 20.0s | H.264 High yuv420p 640×360 30fps + AAC-LC，`+faststart` | 剪辑版单视频 master，烧录 `EDITED` / 帧号 / 进度条 |

三文件合计约 1.62 MiB（1,703,019 bytes），低于 5 MB 上限；产物已入库，克隆后运行 demo、e2e 与 Pages 部署不需要 ffmpeg 或 Swift。

`apps/demo/scripts/generate-media.sh` 负责重建全部素材：

- `set -euo pipefail`，先探测 `ffmpeg` / `ffprobe`（需要 `libx264` 与 `aac`）以及系统字体候选列表，可用 `FFMPEG`、`FFPROBE`、`SWIFT`、`FONT_FILE` 环境变量覆盖。
- 音轨用 ffmpeg `lavfi` 合成；画面由 `apps/demo/scripts/render-frames.swift` 用 CoreGraphics/CoreText 逐帧光栅化（当前 ffmpeg 构建不含 `drawtext`），再交给 ffmpeg 编码并加 `+faststart`。
- 脚本可重复运行并覆盖输出，最后打印 ffprobe 摘要；三文件合计超过 5 MB 时以非零状态退出。
- 因此再生成需要 macOS、Swift 与带 `libx264` / `aac` 的 ffmpeg；只运行 demo 或 CI 不需要这些工具。

## 目录地图

```
apps/demo/
  index.html             # 入口与内联 SVG favicon
  src/
    App.tsx              # 中文工作台 UI：舞台、控件、调试面板、事件流、故障按钮
    main.tsx             # React 挂载
    demo-item.ts         # 完整版/剪辑版 PlayerItem（基于 BASE_URL 拼媒体 URL）
    display.ts           # buffering 显示语义掩码（resolveBufferingDisplay）
    fault-injection.ts   # demo 层模拟卡顿注入器
    event-log.ts         # 事件行格式化、role 归因、容量上限 80
    format.ts            # 秒、带符号 drift、mm:ss 与时间戳格式化
    styles.css           # 纯 CSS 暗色工作台与响应式
    *.test.ts            # Vitest 单测
  e2e/demo.spec.ts       # Playwright 真实 Chrome 用例
  scripts/
    generate-media.sh    # 素材重建入口
    render-frames.swift  # CoreText 帧渲染器
  public/media/          # 三个合成媒体产物
  playwright.config.ts   # chrome 通道、4174 preview、workers 1、retries 0
  vite.config.ts         # base: "/dual-track-player/"
  vitest.config.ts
  tsconfig.json
```

`pnpm test` 同时运行 `packages/player` 与 `apps/demo` 的 Vitest；demo 单测是纯 Node 测试，覆盖媒体 URL 映射、格式化、事件流格式化/容量上限、卡顿注入器的状态机与 buffering 显示语义掩码（`display.ts`，`resolveBufferingDisplay`）。

## 调试面板与指标

面板只读 `PlayerSnapshot` 与 `PlayerGroupHealth`，不复制或修改内核状态；每个指标元素的 `data-value` 是机器可读值，文本是给人看的展示。字段的权威定义见 `packages/player/src/types.ts` 与 [docs/design/kernel.md §4](../../docs/design/kernel.md)。

| 指标 | 含义 |
| --- | --- |
| `status` | master 驱动的 `PlayerStatus`：`idle` / `loading` / `ready` / `playing` / `paused` / `ended` / `error`。 |
| `variant` | 已提交的变体 id：`complete` 或 `edited`；切换等待期间另显示「切换中」。 |
| `master` / `follower` | 当前主从轨：`audio` / `visual`；无 follower 时为空串。 |
| `drift` | follower 相对期望循环位置的有符号偏差（秒），按循环时长取最短环形距离。 |
| `buffering` | master 正在缓冲；完整版表示声音卡顿，剪辑版表示单视频卡顿。仅当 `status=paused` 且无挂起变体切换（`pendingVariant === null`）时按显示语义掩码为 `false`，数值旁显示「掩码」小标（`metric-buffering-chip`，所有视口可见）；有挂起切换时不掩码，hint 为「切换新版本中」。内核位在下次 `playing` 清零（见「已知限制」）。 |
| `followerBuffering` | follower 自己处于缓冲/卡顿（画面冻结、音频继续），与 `buffering` 正交。 |
| `followerSettling` | 输运层刚给 follower 下过 seek 的守卫窗口（窗口内第一帧 `playing` 不被动对表）。 |
| `followerReady` | 当前变体的 follower 轨是否已就绪。 |
| `blocked` | 浏览器拒绝自动播放；本 demo 关闭 `autoPlay`，正常流程应保持 `false`。 |
| `followerError` / `error` | follower 的非致命错误 / 顶层错误（代码或 `none`）。 |
| `position` / `duration` | master 快照位置与时长（秒）；界面同时显示 `mm:ss`。 |

## 事件流

事件流订阅 `player.subscribeEvents`，展示 `sourcechange`、`play`、`playing`、`pause`、`waiting`、`seeking`、`seeked`、`variantchange`、`ended`、`heartbeat` 等 `PlayerEvent`（见 [docs/design/kernel.md §8](../../docs/design/kernel.md)）。

- 最新事件排在最上面，最多保留 80 条（`EVENT_STREAM_CAPACITY`）。
- 每行显示事件类型、`data-role`（`master` / `follower` / 空串）和关键字段，例如位置、drift、`from → to`、变体与时长。
- 事件行同时带 `data-event-type` 与 `data-role`，供 e2e 定位。

## 故障注入（demo 层的模拟）

「让声音卡一下」与「让画面卡一下」是 **demo 层的模拟**，不是内核特性，也不修改内核或绕过 `dispatch(command)` 做正常播放控制。

- **画面卡（follower stall）**：在 `<video>` 上调用 `pause()` 制造真实冻结，同时用 capture 监听吞掉元素与 document 上随之而来的 `pause` 事件，并临时把该元素的 `paused` getter 固定为 `false`，随后派发 `waiting`。内核因此观察到与真实缓冲欠载一致的信号序列：`followerBuffering` 变 `true`、`drift` 随音频继续推进而增大、`status` 保持 `playing`。约 1.4s 后注入器调用 `play()` 并还原 getter 与监听；浏览器发出 `playing`，内核在恢复帧上按正常规则对表，把 `drift` 拉回阈值内。
- **声音卡（master stall）**：对 `<audio>` 执行同一套操作，派发 `waiting` 使 `buffering` 变 `true`，但 `paused` 伪装为 `false` 且 `status` 保持 `playing`；follower 画面继续前进、`drift` 增大。恢复时 `play()` 触发 master 的 `playing`，内核重新对齐 follower。
- 注入期间两个故障按钮禁用并显示「正在模拟…」提示，结束后自动恢复；重复点击不会叠加，且不会产生 seek 风暴；变体切换等待提交（`pendingVariant` 非空）期间故障按钮同样禁用。
- **注入期间暂停（声音卡与画面卡都适用）**：恢复计时只在主时钟 `status` 仍为 `playing` 时调用 `play()`（`shouldResume`）；如果用户中途暂停（或离开 `playing`），恢复只还原 `paused` getter 与监听、不调用 `play()`，并补发一次元素 `pause` 事件（注入时那一笔被吞掉了），让画面/声音保持暂停且 `followerBuffering` 等健康度标志收口；下一次显式播放再由内核起播协议重新对齐。master 卡顿期间暂停时，内核快照的 `buffering` 位在恢复前仍是 `true`（冻结内核的既有边界），demo 在 `status=paused` 且无挂起变体切换时把指标按显示语义掩码为 `false` 并显示「掩码」小标（`metric-buffering-chip`），见「已知限制」。

之所以模拟：e2e 需要稳定、可重复地制造「卡顿 → 恢复」事件序列与观测窗口，真实网络或解码抖动不可控；这套序列与浏览器真实缓冲欠载时内核看到的事件一致（`pause` 被抑制、`paused` 仍为 `false`、`waiting` → `playing`）。

## 进度条与拖动预览

`seek-slider` 的指针拖动走内核的三段式实时预览协议：`pointerdown` 发 `scrubStart`，拖动期间每个 `input` 发 `scrubTo`（轻量落位、不发内核 seek 事件），`pointerup` 发 `scrubEnd`（一次正式 seek 并按拖动前意图恢复）；按下未改变位置、`pointercancel` 或失焦发 `scrubCancel`。键盘方向键与程序化 `change`（如 e2e 的 `.fill()`）没有指针会话，直接 `seek`。`pointercancel` 或失焦属于系统取消：即使已经移动过，也发 `scrubCancel`（不产生 seek 事件、恢复拖动前意图；元素停在最后一次 `scrubTo` 的预览位置，下一次显式 seek 才走正式协议）。指针按下时调用 `setPointerCapture`，在窗口外释放也能收到 `pointerup`；滑块上的按键会先取消遗留的指针会话。一次拖动只产生一对内核 `seeking` / `seeked` 事件（e2e 第 7、10 条用例断言）。

## testid 契约

e2e 与验收依赖以下稳定的 `data-testid` / `data-value` 契约（数值均为十进制秒，drift 带符号）：

| 元素 | `data-testid` | `data-value` / 行为 |
| --- | --- | --- |
| 状态 | `metric-status` | `idle` / `loading` / `ready` / `playing` / `paused` / `ended` / `error` |
| 变体 | `metric-variant` | `complete` / `edited` |
| 主从轨 | `metric-master`、`metric-follower` | `audio` / `visual` / 空串 |
| 漂移 | `metric-drift` | 带符号十进制秒，如 `-0.012` |
| 位置/时长 | `metric-position`、`metric-duration` | 十进制秒 |
| 缓冲标志 | `metric-buffering`、`metric-follower-buffering`、`metric-follower-settling` | `true` / `false` |
| 掩码小标 | `metric-buffering-chip` | 暂停掩码期间出现在 `metric-buffering` 数值旁；恢复播放或出现挂起切换后消失 |
| 辅助指标 | `metric-follower-ready`、`metric-blocked`、`metric-follower-error`、`metric-error` | `true` / `false` / 错误代码 / `none` |
| 播放切换 | `btn-play-toggle` | 按钮，可访问名称随状态变化（播放 / 暂停 / 从头播放） |
| 变体切换 | `btn-variant-complete`、`btn-variant-edited` | 按钮，文本含「完整版」/「剪辑版」 |
| 故障注入 | `btn-stall-audio`、`btn-stall-visual` | 按钮，文本「让声音卡一下」/「让画面卡一下」；注入中禁用并带 `aria-busy="true"` |
| 进度条 | `seek-slider` | `<input type="range">`，`aria-label="播放进度"`，范围 `0..duration`；指针拖动走 `scrub*`，键盘/程序化 change 走 `seek` |
| 事件流 | `event-stream` | 容器；每条记录为 `event-row`，带 `data-event-type` 与 `data-role` |

## 部署

- 生产构建固定 `base: "/dual-track-player/"`，由 `.github/workflows/pages.yml` 在 CI 于 `main` 上由 push 触发并成功结束后（`workflow_run`，仅接受同仓库 `push` 事件；checkout 该次 CI 的 `head_sha`）或手工 `workflow_dispatch` 时构建 `apps/demo/dist` 并部署到 GitHub Pages：<https://bignosecss.github.io/dual-track-player/>。
- Pages 需要维护者在仓库设置中把 Source 设为 GitHub Actions；工作流本身使用 `pages: write`、`id-token: write` 与 `pages` concurrency。
- 页面不发起任何运行时外部请求；页头外链使用绝对 URL：GitHub 仓库、设计文章（GitHub blob）与活架构图（在线交互页 <https://bignosecss.github.io/dual-track-player/architecture/index.html>，由 Pages workflow 把自包含的 `docs/architecture/index.html` 复制到 `apps/demo/dist/architecture/` 一并部署）。
- 架构图的 PNG / SVG / MP4 / GIF 导出留在 `docs/architecture/exports/`，不进入 demo 部署产物。

## e2e

`pnpm test:e2e` 先执行 `pnpm build:demo`，再由 `apps/demo/playwright.config.ts` 启动 `vite preview --port 4174 --strictPort`，用真实 Google Chrome（`channel: "chrome"`，headless）访问 `http://127.0.0.1:4174/dual-track-player/`。配置为 `workers: 1`、`retries: 0`、`forbidOnly: true`（只拦截 `.only`）；spec 中不含 `skip` / `only` / `fixme`，每个用例捕获 `pageerror`、console error、失败请求与 HTTP ≥ 400 并断言为空。用例的状态同步一律用 `expect.poll` / 定位器断言；仅保留少量命名常量的观察窗口（`SEEK_STORM_WINDOW_MS`、`FROZEN_SAMPLE_MS`、`SEEK_COUNT_WINDOW_MS`、`RECOVERY_GRACE_MS`），用于计数 seek 风暴、证明 ended 期间时间冻结与给错误续播留出暴露窗口。

用例位于 `apps/demo/e2e/demo.spec.ts`：

1. 完整版起播 + 无 seek storm：`metric-status=playing`、音频与视频同时推进且循环对齐、2.5s 稳定窗口内 video `seeking` ≤ 2、`drift` ≤ 0.2、`followerSettling` / `followerBuffering` / `buffering` 为 `false`。
2. 播完后 seek + play 重启两轨：seek 接近结尾进入 `ended` 且两轨停止；seek 到 10s 后播放从 10s 继续并对齐；`ended` 后直接点播放从头（约 0s）重启两轨。
3. 让画面卡一下：`followerBuffering=true`、`|drift| ≥ 0.5`、音频继续而视频冻结；恢复后 `followerBuffering=false`、`|drift| ≤ 0.2`、视频恢复推进且恢复窗口 video `seeking` ≤ 2。
4. 让声音卡一下：`buffering=true`、`status` 保持 `playing`、音频冻结而视频继续、`|drift|` 增大；恢复后 `buffering=false`、`|drift| ≤ 0.2`、两轨继续推进且 `seeking` 有界。
5. 变体切换：切到剪辑版后 `master=visual`、`follower` 为空、`video.src` 指向 `/dual-track-player/media/edited.mp4`、时长约 20s；切回完整版恢复 `audio` master 与 `visual` follower 且对齐；事件流出现 `variantchange` / `sourcechange`。
6. 375×812 响应式与键盘：`scrollWidth <= innerWidth + 1`；所有按钮有可访问名称；Tab 可聚焦播放按钮且有明显 focus 轮廓；Space / Enter 切换播放与暂停。
7. 拖动进度条走 scrub 三段式：真实指针从约 20% 拖到 50%，事件流只新增一对 `seeking` / `seeked`（`scrubTo` 不产生内核事件），位置落到目标区间，播放继续且两轨对齐。
8. 画面卡顿期间暂停：注入中点击暂停，恢复计时结束（提示消失）后音频与视频都保持暂停、视频时间冻结、`status=paused`、`followerBuffering=false`、`followerSettling=false`；再点播放两轨一起恢复对齐。
9. 声音卡顿期间暂停：注入中点击暂停，`metric-buffering` 立即按显示语义为 `false` 并出现 `metric-buffering-chip`「掩码」小标（内核 `buffering` 位在下次 `playing` 才清零；窄屏 ≤520px 的 hint 也显示「暂停时按显示语义掩码」）、画面同步暂停；恢复计时结束后音频与视频保持暂停、`status=paused`、`buffering=false`、小标仍在；再点播放两轨恢复、`buffering=false` 且小标消失。
10. 指针在滑块外释放：把指针拖到滑块下方视口外再松开，`setPointerCapture` 仍送达 `pointerup`，事件流只新增一对 `seeking` / `seeked`，位置落到目标区间，播放继续且两轨对齐。

需要单独运行已构建产物的 e2e 时用 `pnpm --filter demo test:e2e`（不会先 build）。HTML 报告输出到 `apps/demo/playwright-report`，失败时的 trace/screenshot 在 `apps/demo/test-results`；两者已被 `.gitignore` 忽略，CI 在失败时上传。

## 已知限制

- 故障注入只在元素与事件层模拟缓冲欠载，不模拟真实网络抖动、解码错误或浏览器缓冲策略。
- 内核（冻结，未改）的顶层 `buffering` 位在 master `waiting` 后收到 pause 时不会自行清零；仅当 `status=paused` 且无挂起变体切换（`pendingVariant === null`）时，demo 把指标掩码为 `false` 并在数值旁显示「掩码」小标（`metric-buffering-chip`，所有视口可见），下一次播放的 `playing` 事件清零内核原值；挂起切换期间不掩码且 hint 为「切换新版本中」。显示规则由 `resolveBufferingDisplay`（`src/display.ts`，5 条单测）实现，e2e 第 9 条覆盖声音卡顿中暂停与小标出现/消失。
- settling 守卫的置位瞬间与抑制路径（输运层 seek 置位 `followerSettling`、慢 seek 的恢复帧跳过被动对表、`seeked` 立即释放）由内核单测 `packages/player/src/media/group.test.ts`、属性测试 `follower-sync.property.test.ts` 与不变量 `follower-seek-settling` 证明；真实 Chrome e2e 观测的是恢复后的稳定态（`followerSettling=false`、`drift` 收敛、恢复窗口 follower 的 seek 有界）。
- 视觉轨是 8s 循环，`drift` 以最短环形距离表示；demo 也不实现设计预留的 continuous 同步模式（`PlayerOptions` 尚无 `syncMode` 选项）的 playbackRate 微调。
- 素材重建依赖 macOS Swift/CoreText 与带 `libx264` / `aac` 的 ffmpeg；Linux 构建直接使用已入库的媒体产物。
- e2e 仅在真实 Chrome 上验证（H.264/AAC 解码所需）；其他浏览器不在门禁范围内。

## 相关文档

- 内核设计与冻结契约：[docs/design/kernel.md](../../docs/design/kernel.md)
- 内核导出面、命令、不变量与限制：[packages/player/README.md](../../packages/player/README.md)
- 决策记录：[.agents/notes/implemented/2026-12-21-sanitized-demo.md](../../.agents/notes/implemented/2026-12-21-sanitized-demo.md)
