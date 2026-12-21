# dual-track-player

**双轨播放：当完整音频是主时钟，静音循环的视频怎么跟。**

A framework-free headless player kernel for two-track playback — the complete audio is the single master clock, a muted looping video is its follower — built on one-way state flow, a pure transport-sync rule set, and property-based tests.

> 状态：内核已可用（`packages/player`，146 个测试 / 13 条 PBT 不变量）。脱敏 demo 与深度文章见 [Roadmap](#roadmap)。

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

## 仓库结构

```
packages/player      内核库（包名 dual-track-player）：core / react / testing 三个导出面，零运行时依赖
apps/demo            Vite + React 脱敏 demo（合成素材）—— M3，占位中
docs/                设计文档与文章
.agents/notes/       决策记录（为什么、放弃了什么）
scripts/             边界守卫
```

## 快速开始

```sh
pnpm install
pnpm test              # 146 个测试（含 fast-check 属性与不变量场景）
pnpm typecheck
pnpm lint
pnpm check:boundary    # 内核保持业务无关
pnpm check             # lint + boundary + typecheck + test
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

React 绑定、事件流、续播与常驻元素等契约见 [packages/player/README.md](packages/player/README.md)。

## Roadmap

- [x] **M0–M2 内核**：headless 内核 + 输运同步规则（`planFollowerSync`、settling 守卫）+ 属性测试
- [ ] **M3 脱敏 demo**：ffmpeg 合成的音轨与循环视觉轨（画面烧录帧号 / 秒数，肉眼可见 drift）、剪辑版单视频、调试面板（`drift` / `followerSettling` / 事件流）、"让声音卡一下 / 让画面卡一下"按钮；部署 GitHub Pages
- [ ] **M4 文章**：《双轨播放：当完整音频是主时钟，视频怎么跟》
- [ ] **M5（可选）**：Playwright e2e（无 seek storm；播完后 seek + play 重启两轨）

## License

[MIT](LICENSE)
