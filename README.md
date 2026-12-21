# dual-track-player

**双轨播放：当完整音频是主时钟，静音循环的视频怎么跟。**

A framework-free headless player kernel for two-track playback — the complete audio is the single master clock, a muted looping video is its follower — built on one-way state flow, a pure transport-sync rule set, and property-based tests.

> 状态：内核、脱敏 demo、深度文章与活架构图均已可用 —— 内核 `packages/player` 146 个测试 / 13 条 PBT 不变量，demo 15 个单测 + 10 个真实 Chrome e2e，架构图 15 条门禁。

**在线 demo**：<https://bignosecss.github.io/dual-track-player/> · **活架构图**：<https://bignosecss.github.io/dual-track-player/architecture/index.html> · **深度文章**：[docs/articles/dual-track-playback.md](docs/articles/dual-track-playback.md)

**At a glance (English)** — A zero-dependency headless TypeScript kernel for two-track playback: the complete audio is the sole master clock and a muted looping video follows it through `masterTime % followerDuration` — transport-state sync, not A/V lip-sync. Ships with a sanitized live demo, a Chinese deep-dive [article](docs/articles/dual-track-playback.md) (English abstract below), a living isometric [architecture diagram](https://bignosecss.github.io/dual-track-player/architecture/index.html), 10 real-Chrome e2e cases, 10 fast-check sync properties and 13 PBT invariants. Repo history is sanitized and the kernel stays domain-free (`pnpm check:boundary`, `pnpm check:sanitize`).

## 它解决什么

同一个作品有两个版本，共用一份播放器：

| 版本 | 主时钟 | 从轨 | 声音 |
| --- | --- | --- | --- |
| 剪辑版 | 单个视频元素 | — | 视频 |
| **完整版** | **完整音频**：时间轴、进度、状态、唯一声源 | 剪辑视频：`muted` + `loop` 的纯视觉轨 | 音频 |

这不是 A/V lip-sync，而是**输运状态同步**：play / pause / seek / 缓冲 / 错误 / 结束只有一个权威（主时钟），从轨按 `masterTime % followerDuration` 取模跟随。内核把这件事做成可验证的规则：

- **单向状态流**：元素 → core（唯一写者）→ `PlayerSnapshot` → UI；UI 只 `dispatch(command)`。follower 的事件永不写 `status` / `currentTime`。
- **`follower-canplay` 永不对齐**：`canplay` 每次 seek 后都会再来，在它里面写 `currentTime` 会发起下一次 seek、再送来下一个 `canplay` —— 停不下来的**寻址风暴**，画面冻住而声音继续。
- **settling 守卫**：输运层每写一次 follower seek 就置位；已缓冲的 seek 由 `seeked` 立即释放，卡顿过的等恢复的 `playing` 帧 —— 防止慢 seek 把被动对表重新武装成周期性的对齐循环。
- **属性测试**：13 条不变量在 fast-check 随机场景（200 轮）下检查，`INVARIANTS.md` 由注册表生成；同步规则另有 10 条独立属性测试（含 canplay 突发、loop 回绕不变性、非法输入）。

完整设计见 [docs/design/kernel.md](docs/design/kernel.md)。

## 在线 demo

**<https://bignosecss.github.io/dual-track-player/>**（源码与素材说明：[apps/demo/README.md](apps/demo/README.md)）

- 完整版：60s 合成音频是主时钟，8s 静音循环视觉轨按 `masterTime % 8` 跟随；画面烧录 `LOOP ss.ss` / `FRAME n`，肉眼就能对照音频时间看出 drift。
- 剪辑版：20s 单视频同时提供画面、声音与时间轴；切换版本就是一次 master 选举（`master: audio → visual`）。
- 调试面板：实时显示 `status / master / follower / drift / buffering / followerBuffering / followerSettling` 与事件流；「让声音卡一下」「让画面卡一下」是 demo 层的模拟卡顿，用来观察卡顿时标志与 drift 如何变化、恢复后如何对表。
- 素材全部由脚本合成并入库（ffmpeg 合成音轨与编码，Swift/CoreText 烧录画面文字；`pnpm media:demo` 可重建），页面无外部网络请求、无 UI 库。

| 完整版播放中 | 「让画面卡一下」卡顿中 |
| --- | --- |
| ![完整版播放中：status=playing、master=audio、follower=visual、drift=+0.046 s，舞台画面烧录 LOOP 1.93s / FRAME 058](docs/articles/assets/complete-desktop.png) | ![「让画面卡一下」卡顿中：followerBuffering=true、buffering=false、drift=-0.745 s，画面冻结而音频继续](docs/articles/assets/stall-follower.png) |

左：完整版正常播放（`status=playing`、`drift=+0.046 s`）。右：点击「让画面卡一下」约 0.84s 后的卡顿中状态 —— 画面轨 `followerBuffering=true`、顶层 `buffering=false`、`drift=-0.745 s`，声音继续而画面冻结；恢复帧触发被动对表把画面拉回阈值内。更多见[深度文章](docs/articles/dual-track-playback.md)。

## 活架构图

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture/exports/dual-track-player-architecture-loop-dark.gif" />
  <img src="docs/architecture/exports/dual-track-player-architecture-loop-light.gif" alt="Living isometric architecture diagram of dual-track-player: the demo UI dispatches commands through the React bindings to core (createPlayer / PlayerMachine), which drives MediaGroup and the pure planFollowerSync rule that keeps the muted looping video follower in step with the audio master clock, while the testing bench verifies the loop." width="880" />
</picture>

[Interactive diagram (live)](https://bignosecss.github.io/dual-track-player/architecture/index.html) · [source page](docs/architecture/index.html) · [MP4 (light)](docs/architecture/exports/dual-track-player-architecture-light.mp4) · [MP4 (dark)](docs/architecture/exports/dual-track-player-architecture-dark.mp4) · [Architecture notes](docs/architecture/README.md)

10 s 无缝循环的等距架构图：demo UI → React 绑定 → `createPlayer` / `PlayerMachine` → `MediaGroup` 与纯函数 `planFollowerSync` → `audio` 主时钟 / `video` 从轨，落在 testing 与边界守卫上；三枚 accent 光点分别走 command、受守卫的 follower seek 与事件/快照回流。交互页支持 Auto / Light / Dark / Pause 与 reduced motion，导出存放在 [`docs/architecture/exports/`](docs/architecture/exports/)。

## 深度文章

[《双轨播放：当完整音频是主时钟，视频怎么跟》](docs/articles/dual-track-playback.md)

One work ships two renditions through a single headless player. The edited rendition is a self-contained video; the complete rendition treats the full audio track as the sole master clock while a muted, looping video follows it through `masterTime % followerDuration`. This is transport-state sync, not A/V lip-sync. The article traces the one-way state flow, master election and single snapshot that organize both elements, then walks through the real `canplay` seek-storm incident and the settling guard that fixed it. Property-based tests pin the sync rules and 13 invariants, real-Chrome end-to-end tests cover the key flows, and the sanitized demo plus living isometric architecture diagram make it runnable evidence.

## 仓库结构

```
packages/player      内核库（包名 dual-track-player）：core / react / testing 三个导出面，零运行时依赖
apps/demo            Vite + React 脱敏 demo（合成素材、调试面板、故障注入）+ Playwright e2e
docs/                设计文档（design/）、深度文章（articles/）、活架构图（architecture/）
.agents/notes/       决策记录（为什么、放弃了什么）
.agents/skills/      可复用的 agent 流程（pre-push checks、code review）
scripts/             边界守卫 + 全仓脱敏守卫
```

## 快速开始

```sh
pnpm install
pnpm test              # 内核 146 个测试（含 fast-check 属性与不变量场景）+ demo 15 个单测
pnpm dev:demo          # 本地 demo：http://127.0.0.1:5173/dual-track-player/
pnpm build:demo        # 生产构建（base /dual-track-player/）→ apps/demo/dist
pnpm test:e2e          # build + Playwright e2e（真实 Google Chrome，10 个用例）
pnpm typecheck
pnpm lint
pnpm check:boundary    # 内核保持业务无关
pnpm check:sanitize    # 全仓脱敏守卫：旧产品名不以明文出现在任何非忽略文件
pnpm check             # lint + boundary + sanitize + typecheck + test
```

活架构图门禁（`drawing.test.mjs` 需 node + ffmpeg，CI `checks` 已运行；`check-page.mjs` 需本机 Chrome，CI `e2e` 已运行；`render.mjs` 需本机 Chrome + ffmpeg 并会重写 `docs/architecture/exports/`，只在本地运行；说明见 [docs/architecture/README.md](docs/architecture/README.md)）：

```sh
node --test docs/architecture/drawing.test.mjs    # 15 条：通用契约 + 项目不变量 + 导出新鲜度
node docs/architecture/build-page.mjs --check     # index.html 自包含且与源码同步
node docs/architecture/check-page.mjs             # 真实 Chrome 交互检查（19 项）
node docs/architecture/render.mjs                 # SVG / PNG@1x@2x / MP4 / GIF + exports/manifest.json
```

最小用法：

```ts
import { createPlayer, createDomAdapter } from "dual-track-player"

const player = createPlayer({
  adapters: {
    audio: createDomAdapter(document.querySelector("audio")!),
    visual: createDomAdapter(document.querySelector("video")!),
  },
})
player.dispatch({
  type: "load",
  item: {
    id: "demo",
    defaultVariant: "complete",
    variants: [
      {
        id: "complete",
        available: true,
        tracks: [
          { kind: "audio", src: "/demo.m4a" },
          { kind: "visual", src: "/demo-loop.webm", loop: true },
        ],
      },
    ],
  },
})
```

> 包目前是 source-first 的 workspace 链接（`private: true`，版本 `0.0.0`），尚未发布到 npm：请在仓库内经 `apps/demo` 或 pnpm workspace 引用。

React 绑定、事件流、续播与常驻元素等契约见 [packages/player/README.md](packages/player/README.md)。

## Roadmap

- [x] **M0–M2 内核**：headless 内核 + 输运同步规则（`planFollowerSync`、settling 守卫）+ 属性测试
- [x] **M3 脱敏 demo**：[apps/demo](apps/demo/README.md) + 在线 <https://bignosecss.github.io/dual-track-player/>（合成素材、调试面板、事件流、故障注入、变体切换）
- [x] **M4 文章**：[《双轨播放：当完整音频是主时钟，视频怎么跟》](docs/articles/dual-track-playback.md)
- [x] **M5 Playwright e2e**：真实 Chrome 10 个用例（无 seek storm；播完后 seek + play 重启两轨；卡顿恢复；master 选举；scrub 拖动；两种卡顿中暂停不幽灵续播且健康度收口（暂停时 `buffering` 按显示语义掩码）；滑块外释放；375px 与键盘）
- [x] **活架构图**：[docs/architecture/index.html](docs/architecture/index.html)（10 s 循环等距图 + SVG / PNG / MP4 / GIF 导出）

## License

[MIT](LICENSE)
