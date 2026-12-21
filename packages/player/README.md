# dual-track-player

> 定位：**播放器内核包契约**（边界 / 导出面 / 命令 / 事件流 / 同步规则 / 续播机制）。
> 不负责：字段级规格（→ [`src/types.ts`](./src/types.ts)）、设计理由与完整协议（→ [`docs/design/kernel.md`](../../docs/design/kernel.md)）、可断言性质清单（→ [`INVARIANTS.md`](./INVARIANTS.md)）。

业务无关的 **headless 播放器内核**：单向状态流 + 主从媒体组同步，覆盖"完整音频当主时钟、静音循环视频当从轨"的双轨场景。

**本包不含任何 UI / 样式 / 布局 / 文案 / i18n**，界面由消费方按自己的设计系统实现。

## 边界

| 进包 | 不进包（留在应用） |
| --- | --- |
| 媒体编排、主从同步、状态机、命令、事件流、能力探测（全屏 / PiP / 自动播放被拒）、cue 数据 | 后端字段名与业务类型名、接口层、react-query 等数据请求库、i18n、遥测**传输**、全局键盘监听、续播**存储**、歌词解析与 UI |

- 业务侧负责把接口响应映射成 `PlayerItem`（`variants[].tracks[].kind + src`）。
- 包内**禁止**出现业务标识符与应用耦合导入 —— 由 `pnpm check:boundary` 机械扫描（见 `scripts/check-boundary.mjs`）。

## 三个导出面

```ts
import { createPlayer } from "dual-track-player" // vanilla core：零运行时依赖
import {
  PlayerProvider,
  MediaSlot,
  usePlayerSelector,
} from "dual-track-player/react"
import { createFakeAdapter, flushMediaEvents } from "dual-track-player/testing"
```

- **core**：`createPlayer(options)` → `getSnapshot / subscribe / dispatch / subscribeEvents / subscribePosition / attach / detach / setFullscreenElement / getMediaConfig / getClock / flushHeartbeat / setTelemetryContext / destroy`；另含 DOM 端口工厂 `createDomAdapter` / `createDomFullscreenPort` / `createDomPictureInPicturePort`（`/react` 也转出这三个）与策略 `attachResumePolicy`（续播，存储在应用）、`attachTelemetryPolicy`（会话统计）。
- **react**：只有数据订阅、命令派发与 ref 注入点（`MediaSlot` = 裸元素绑定，`useFullscreenRef` = 全屏目标）——**没有任何 UI 组件**；另有 `usePlayer / usePlayerDispatch / usePlayerEvents / useCreatePlayer` 等钩子。`usePlayerSelector` 的 selector 需要稳定引用（模块级或 `useCallback`），内联 selector 只适合返回原始值。
- **testing**：`FakeMediaAdapter` 让状态机与输运协议可纯单测（node 环境，不需要 DOM）。

## 三条铁律（实现与接入都别绕开）

1. **单向流**：媒体元素 → core（唯一写者）→ 快照 → UI；UI 只 `dispatch(command)`。follower 元素的事件只进健康度与"恢复对表"，**永不写快照的 `status` / `currentTime` / `blocked` / 顶层 `error`**（快照里的时间恒为主时钟）。
2. **属性策略归 core**（`PlayerOptions.media`）：应用的 JSX 只负责元素的存在与布局，**不要**给 `<MediaSlot>` 传 `src` / `muted` / `loop` / `preload` / `playbackRate`。
3. **位置用 `getClock()`**：快照里的 `currentTime` / `duration` 是上次媒体事件时的值（可能滞后一个 `timeupdate` 周期），精确落点 / 统计要走 `getClock()`。

## 命令

```bash
pnpm --filter dual-track-player test        # vitest（node 环境，纯逻辑）
pnpm --filter dual-track-player typecheck   # tsc -p tsconfig.json
pnpm --filter dual-track-player invariants:write   # 改了不变量注册表后重写 INVARIANTS.md
```

根命令 `pnpm test`（`pnpm -r`）、`pnpm typecheck`、`pnpm check` 会自动纳入本包。

## 装载语义：`load` 幂等，`reload` 强制

- `load(item, variant?)` 是**声明式**的：同一「条目 + 变体 + 媒体轨」已装载时不重装媒体（不重置播放、不发 `sourcechange`）。展示面切换会重挂载组件并再发一次相同的 `load`，幂等化让这一步不打断播放 —— 否则续播策略会对 `sourcechange` 回一个 seek，慢设备上表现为切面瞬间的 `waiting`。
- 需要**强制重新装载**（错误重试、重新打开同一作品）时用 `reload`。
- 判定用轨道的 `kind + src`：`label` / `cues` / `timeline` 不参与；`src` 变化（重新签名的 URL）算新媒体，仍会重新装载；`error` 态不算同一媒体（重复 `load` 视作重试）。
- 命中幂等时**仍会刷新条目数据**：同一条目后来补到的 `cues` / `label` / `aspectRatio` 下一次 `load` 就在快照里可见，不重置播放、不发 `sourcechange`。
- **挂载契约**：消费方必须为当前变体里的每个 `kind` 提供 adapter；未挂载 = `loading`（不是错误）。这是 R1 的预期语义，不是卡住。
- **装载完按意图补一次起播尝试**：重复装载同一「条目 + 变体 + 轨道」（`reload`）时元素既不会换 `src`、也不会再来 `canplay`，起播不能只靠媒体事件（否则表现为"点开后停在暂停"）。意图来自 `autoPlay`（默认 `true`，UI 的 `play` / `pause` 命令会改它）。

## 输运协议与 follower 同步

主从规则固定：当前变体含 `audio` → audio 是 master、visual 是 follower；否则 visual 是 master、没有 follower。完整协议见 [docs/design/kernel.md §5 / §11](../../docs/design/kernel.md)；规则实现是纯函数 [`planFollowerSync`](./src/media/follower-sync.ts)。

- **起播**：等两端 `canplay` → 只调 `master.play()` → master `playing` 后才拉起 follower。
- **暂停**：先 master（立即停声）后 follower。
- **seek**：两端暂停 → 落位（follower 按 `masterTime % followerDuration` 取模）→ master `seeked` 后恢复。
- **`follower-canplay` 永不对齐**：`canplay` 每次 seek 后都会再来，在它里面写 `currentTime` 会发起下一次 seek、再送来下一个 `canplay` —— 一个停不下来的寻址循环（画面冻住、声音继续）。`canplay` 只允许在"master 在播、follower 停着"时**重试 `play()`，绝不 seek**。
- **settling 守卫**：输运层每写一次 follower seek 就置 `group.followerSettling`（进快照健康度）。已缓冲的 seek 由 follower 的 `seeked` 立即释放；seek 后报过 `waiting` / `stalled` 的，守卫保持到恢复的 `playing` 帧（该帧跳过被动对表），之后才按阈值恢复对表。
- **阈值**：强制对齐（起播 / seek / `loadedmetadata`）同点 0.05s 内不写；被动对表（`playing` 恢复帧）偏差 ≥ 0.15s 才落位；偏差按循环最短距离算（回绕点不产生假偏差）；`timeupdate` 不是触发器。
- **卡顿不联动，恢复要对表**：`buffering` 遮罩只看 master；follower 的卡顿走正交的 `group.followerBuffering`。任一方恢复 `playing` 时把 follower 拉回 `map(masterTime)`（≥ 0.15s 才落位）。
- **master `ended` = 作品结束**：意图落到 `pause` 的**同时**内核把两端一起停（完整版的视觉轨常是 `loop` 轨，不主动停就会一直转）。播不播下一条是应用的事。
- **同点 seek**：目标与当前位置相差 ≤ 0.05s 且没有另一次 seek 在路上（`seeking` 端口）→ 直接判定完成（不暂停元素、不等事件）。照标准路径走会把 transport 停在"等一个永远不来的事件"上。
- **`play()` 被拒三类归因**：`NotAllowedError` → `blocked`；`AbortError`（被我们自己的 pause / seek / 换源打断）→ 不是错误、不撤起播意图；其余 → `error`。
- **follower 错误非致命**：只进 `group.followerError`，不写顶层 `error` / `status`；清掉 follower 生命周期，音频继续。
- **两端同速率**：`playbackRate` 同时写两端（follower 保持 1× 会持续掉队）。

## 监控与事件流

事件流是行为数据与监控的**唯一出口**。应用侧接上遥测策略即可，传输出包：

```ts
const telemetry = attachTelemetryPolicy(player, {
  onEvent: (record) => {
    /* 落库 / 上报 / 打点 */
  },
})
const stats = telemetry.stats() // playedMs / seekCount / bufferCount / followerBufferCount / blockedCount / maxDrift …
```

排障关键事件：`blocked`（自动播放被拒）、`error` / `waiting`（**都带 `role`**：出错 / 卡住的是哪条轨）、`resync`（drift 纠正，**continuous 模式预留、当前不产生**）、`heartbeat`（累计播放毫秒 + 主时钟位置）。`play` / `playing` / `pause` 也带 `role`：完整版两端各发一次，统计里的 `playCount` / `pauseCount` 只认 master。`heartbeat` 是累计观看时长的正确载体 —— 不要用单点 `currentTime` 代替。

**卡顿的两种含义是分开的**：快照的 `buffering` 只看 master（"播放真的停了"），follower 的卡顿走正交的 `group.followerBuffering`（"画面跟不上、声音还在走"），统计里也分开成 `bufferCount` / `followerBufferCount`。

### 累计观看时长怎么结算

秒表 `heartbeat.playedMs` 是整个页面会话共用、只增不减的；"某条看了多久"只能按 `当前读数 − 基准` 结算。基准的四个对齐点：**装载**（`sourcechange.playedMs` 自带）、**心跳**（每拍读数）、**换条目**（内核 `applyLoad` 自动补一拍 `flushHeartbeat()`）、**关播放面**（应用主动 `flushHeartbeat()`）—— 缺一个就少算一段。

## 多展示面：常驻元素 + 宿主容器（推荐）

同一份播放器要在多处布局间切换（弹窗 / 小窗 / 播放页 / 嵌入页）时，**不要让每个布局各自渲染 `<video>` / `<audio>`**：元素重建会重缓冲、丢缓冲区间、打断双元素对齐。改为

1. 元素**创建一次、attach 一次**（应用侧持有，或单展示面时用 `<MediaSlot>`）；
2. 每个布局只渲染一个宿主容器，把同一个元素搬进去（`appendChild`）。

搬移**正在播放**的媒体元素不会暂停 / 重置 / 重缓冲（Chromium 探针实测）。两条必须自己保证的不变量：无主时把元素停泊在文档内的隐藏容器（不要留在即将被移除的子树里）；`detach` / 交还时做**身份校验**（退出动画期间新旧两棵树共存，旧树不得夺走新树的元素）。

## 续播：机制在包，存储在应用

```ts
const resume = attachResumePolicy(player, {
  storage: createMemoryResumeStorage(), // 会话内内存；应用侧可换成持久化实现（如 localStorage）
  isEnabled: () => resumeEnabled, // 某些展示面不参与（嵌入页 / 后台预览）
})
resume.capture() // 应用在卸载 / 最小化前可主动补一次
```

- 游标按 `(itemId, variant)` 隔离：两个版本时间线不同，不跨版本续播；
- 进度 ≥ `completeRatio`（默认 0.95）视为看完，清除游标而不是"续播到结尾"；
- 跨会话 / 跨设备只需实现同一个 `ResumeStorage`（`get / set / delete`）接到 localStorage 或服务端，引擎与组件都不需要改动。

## 状态与进度

- `PlayerSnapshot` 是 UI 唯一的读入口（`status` + 正交的 `buffering` / `seeking` / `scrubbing` / `blocked` + 主时钟时间轴 + 翻译后的 `volumeLevel` 等），字段表见 [docs/design/kernel.md §4](../../docs/design/kernel.md)。
- `buffered` 是 **master 轨**的 `buffered` 区间（暂停时也随 `progress` 更新）。UI 画"已缓冲"只认它 —— 不要用 `seekable`（通常一开始就是整段），也不要试图读 HTTP / CDN 缓存；浏览器没有那个 API。
- **live scrubbing** 走三段式命令：`scrubStart` 暂停两端并记住拖动前是否在播；`scrubTo` 轻量落位（`fastSeek` 可用则用，否则回退 `currentTime`；seek 未完成时只记最新目标，`seeked` 后再落位），不发 seek 事件；`scrubEnd` 才走一次正式 seek 并按原意图恢复；`scrubCancel` 收尾"按下但没改值"的手势（不产生 seek）。一次手势只发一对 `seeking` / `seeked`。
- 事件流（`subscribeEvents`）是行为数据与监控的唯一来源；`heartbeat` 携带**累计播放毫秒**与主时钟位置。

## 不变量与边界守卫

- 可断言机制的清单见 [INVARIANTS.md](./INVARIANTS.md)（由 `src/testing/invariants/registry.ts` 生成；fast-check 随机场景 + 固定场景检查，共 13 条）。
- 同步规则的独立属性测试见 `src/media/follower-sync.property.test.ts`。
- 边界守卫：`pnpm check:boundary` 扫描本包源码，包内出现 `@/`、旧兄弟包、react-query / i18n / firebase / zustand / next、逃出包目录的相对导入、业务标识符，或 `package.json` 出现运行时依赖 / 未登记的 devDependency，即失败。
