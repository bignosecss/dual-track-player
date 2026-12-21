# Kernel design

> 本文是 `packages/player` 的设计依据：为什么这样分层、为什么这些规则长这样。
> 字段级规格以 [`packages/player/src/types.ts`](../../packages/player/src/types.ts) 为准；包契约见 [`packages/player/README.md`](../../packages/player/README.md)；可断言性质的清单见 [`packages/player/INVARIANTS.md`](../../packages/player/INVARIANTS.md)。
>
> 源码注释里的 `kernel.md §N` 指向本文对应的编号小节。

## 两条轨，一个播放器

同一个作品有两种可切换的版本（rendition）：

| 版本 | 主时钟（master） | 从轨（follower） | 声音来源 |
| --- | --- | --- | --- |
| **剪辑版**（edited） | 单个视频元素：画面 + 声音 + 时间轴 | 无 | 视频元素 |
| **完整版**（complete） | 完整音频元素：时间轴、进度、状态、**唯一的声音** | 剪辑视频：`muted` + `loop` 的纯视觉轨 | 音频元素 |

完整版不能合成为单文件（内容管线如此），所以必须两个媒体元素同时在场。

**关键降级**：这不是 A/V lip-sync（那要 < 40ms 的对齐精度）。follower 是静音、循环、时长与完整版音频**本就不同**的装饰轨，时间轴按 `masterTime % followerDuration` 取模映射。问题因此不是"逐帧对齐"，而是**输运状态同步**：play / pause / seek / 缓冲 / 错误 / 结束只有一个权威来源（主时钟），从轨只是跟随。这一句话把难题降级成了有限状态机问题 —— 后面所有的"阈值"都只服务于观感（别平白抖一下画面），而不是唇音同步。

---

## §1 一个内核包，三个导出面

内核是一个**业务无关的 headless 包**（`dual-track-player`）：只做媒体编排、主从同步、状态机、命令、事件流、能力探测（全屏 / PiP / 自动播放被拒）与 cue 数据，**不含任何 UI、样式、布局、文案、i18n**，界面由消费方自写。

```ts
import { createPlayer } from "dual-track-player"          // vanilla core：零运行时依赖
import { PlayerProvider, MediaSlot, usePlayerSelector } from "dual-track-player/react"
import { createFakeAdapter, flushMediaEvents } from "dual-track-player/testing"
```

- **core**：`createPlayer(options)` → `getSnapshot / subscribe / dispatch / subscribeEvents / subscribePosition / attach / detach / setFullscreenElement / getMediaConfig / getClock / flushHeartbeat / setTelemetryContext / destroy`；另含 DOM 端口工厂（`createDomAdapter` / `createDomFullscreenPort` / `createDomPictureInPicturePort`）与两个策略（`attachResumePolicy`、`attachTelemetryPolicy`）。
- **react**：只有数据订阅、命令派发与 ref 注入点（`MediaSlot` = 裸元素绑定，`useFullscreenRef` = 全屏目标），没有任何 UI 组件；`react` 是**可选** peerDependency。
- **testing**：`FakeMediaAdapter` + `flushMediaEvents` + 不变量场景运行器，让状态机与输运协议在 node 环境里纯单测。

包目前是 source-first（`exports` 直接指向 `src/*.ts`，无构建步骤）；发布构建尚未接上。

## §2 边界

| 进包 | 不进包（留在应用） |
| --- | --- |
| 媒体编排、主从同步、状态机、命令、事件流、能力探测、cue 数据 | 后端字段名与业务类型名、接口层、数据请求库、i18n、遥测**传输**、全局键盘监听、续播**存储**、歌词解析与 UI |

- 应用负责把接口响应映射成 `PlayerItem`（`variants[].tracks[].kind + src` 是唯一必需的信息），再把 UI 建在 `PlayerSnapshot` 之上。
- 包内**禁止**出现业务标识符、应用路径别名、应用耦合依赖（react-query / i18n / firebase / zustand / next）与逃出包目录的相对导入；`package.json` 不得有运行时依赖。
- 边界由 `pnpm check:boundary`（[`scripts/check-boundary.mjs`](../../scripts/check-boundary.mjs)）机械扫描，也在 `pnpm check` 与 CI 里。注释里点名的禁词不算违规（扫描前会剥注释），字符串与标识符里出现即失败。

## §3 单向状态流

```
媒体元素 ──事件──▶ MediaGroup ──信号──▶ PlayerMachine ──▶ 快照 PlayerSnapshot ──▶ UI
                     ▲                      │
                     └────── 命令 dispatch(command) ◀────────────── UI（唯一写入口）
```

- 媒体元素只读地产出事件；**只有 core 写状态**；UI 只 `dispatch(command)` 写、只读快照或 `subscribePosition`。
- follower 元素的事件只进健康度（`drift` / `followerBuffering` / `followerError`）与"恢复对表"，**永不写**快照的 `status` / `currentTime` / `blocked` / 顶层 `error`。
- 状态机只持有**意图与离散状态**（intent / pendingVariant / seeking / blocked / error …）；媒体真相（位置、时长、缓冲、音量、就绪）一律现读 `MediaGroup.readings()`，不存在"两份真相"。
- `load` 是**声明式**命令：同一「条目 + 变体 + 媒体轨」已装载时不重装媒体（不重置播放、不发 `sourcechange`）；需要强制重装用 `reload`（详见 §7）。
- **挂载契约**：消费方必须为当前变体里的每个 `kind` 提供 adapter；未挂载 = `loading`（不是错误）。

## §4 唯一快照（canonical snapshot）

UI 只读 `PlayerSnapshot`。它是"翻译表"的产物：把元素事件与状态机翻译成一份稳定的状态词汇。

| 字段 | 来源 | 备注 |
| --- | --- | --- |
| `status` | `statusOf()` 唯一派生 | `idle / loading / ready / playing / paused / ended / error` |
| `buffering` / `seeking` / `scrubbing` / `blocked` | master 事件、命令、自动播放被拒 | 与 `status` **正交**，不塞进枚举 |
| `currentTime` / `duration` / `buffered` / `seekable` | **master 元素** | 剪辑版 = video 主时钟；完整版 = audio 主时钟 |
| `playbackRate` | 命令 | **两端同速率**（follower 保持 1× 会持续掉队） |
| `volume` / `muted` / `volumeLevel` | 元素 + 翻译 | `volumeLevel: high \| medium \| low \| off` |
| `variant` / `pendingVariant` / `variants[]` | 变体路由的投影 | 切换中不撒谎：`variant` 提交前不变 |
| `textTracks` / `textTrackEnabled` / `activeCue` | cue 数据 | 解析与渲染归应用 |
| `fullscreen` / `pictureInPicture` | 能力端口 | 各含 `active` / `available` |
| `error` | 元素 error 归一 | 含自动播放被拒（`blocked`，一等状态）与解码 / 网络失败 |
| `group.master` / `follower` / `drift` / `followerReady` / `followerBuffering` / `followerSettling` / `followerError` | 同步引擎 | 调试与监控用；`followerBuffering` 与顶层 `buffering` 正交 |

- **位置要精确就读 `getClock()`**：快照的 `currentTime` / `duration` 是上次媒体事件时的值（可能滞后一个 `timeupdate` 周期）。
- `buffered` 是 master 轨的 `buffered` 区间（暂停时也随 `progress` 更新）；画"已缓冲"只认它，不要用 `seekable`。

## §5 主从媒体组与输运协议

**主从规则包内固定，不交业务**：当前变体的 tracks 含 `kind: "audio"` → audio 是 master、visual 是 follower；否则 visual 是 master、没有 follower。

transport 同步路径（当前唯一实现，适配 loop 视觉轨；`PlayerOptions` 尚未暴露 `syncMode` 选项）的协议：

| 动作 | 协议 |
| --- | --- |
| **起播** | 等两端 `canplay` → **只调 `master.play()`** → master `playing` 后 follower 按 `map(masterTime)` 对齐并 `play()` |
| **暂停** | 先 master（立即停声）后 follower |
| **seek** | 两端暂停 → 设 `master.currentTime` → 设 `follower = map(t)` → 等 master `seeked` 恢复 → 起播协议 |
| **切变体** | `pendingVariant` 置位、`status` 不变 → 新 master `canplay` 后提交 `variant` → 起播协议 |

**卡顿不联动，但恢复要对表**：

- `buffering` 遮罩**只看 master**（"播放真的停了"）；follower 的卡顿走正交的 `group.followerBuffering`（"画面跟不上、声音还在走"）。卡顿时不互相暂停（现有 loop 装饰轨下"画面继续播"才是想要的观感）。
- master 每次真正回到 `playing`（起播 / 卡顿恢复 / seek 后恢复）时，若 follower 与 `map(masterTime)` 的偏差 **≥ 0.15s** 就重新落位；follower 自己卡顿恢复（它自己的 `playing`）时同理。偏差 < 0.15s 不动 —— 平白写一次 `currentTime` 会让画面多一次 seek（抖一下）。
- 偏差按**循环最短距离**计算：0.02s 与 9.98s 在 10s 的循环轨上是 40ms 的错位，不是 ~10s。回绕点因此不会触发假对表。
- 详细规则（`follower-canplay` 永不对齐、settling 守卫、强制对齐阈值 0.05s）见 §11。

**continuous 同步模式（设计预留，未实现；尚无 `syncMode` 选项）**：供未来等长长视频源使用 —— drift `< 0.15s` 不动、`0.15–1s` 用 follower `playbackRate` 微调、`> 1s` 或 seek / buffer / `visibilitychange` 后硬 set，每次纠正发 `resync` 事件。

## §6 React 绑定

包提供 `<MediaSlot kind="visual" | "audio" />`（零样式裸元素 + 内部 ref 绑定，不是 UI 组件）与 `useFullscreenRef()`；**元素的位置、数量（条件渲染）、className、全屏容器、portal、断点全部归应用**。对 core 的四个硬要求：

- **R1 动态挂载**：adapter 支持随时 `attach` / `detach`（React ref 回调、条件渲染）。状态机必须区分"该变体本无此轨"（合法缺席）与"该有但元素未挂载"（= `loading`）。`detach` 带**身份校验**：重叠挂载（退出动画期间新旧两棵树共存）时旧树的卸载不得夺走新树的元素。
- **R2 属性策略归 core**：`src` 懒赋值、`preload`、`muted`、`loop`、`playsInline`、`disablePictureInPicture`、`crossOrigin` 由 `createPlayer({ media })` 配置，**不由 JSX 传**（从根上消灭"React 覆写 core 设定的属性"）。
- **R3 全屏目标 ref 由包注入**：`useFullscreenRef()`，`setFullscreenElement(element, previous)` 同样带身份校验。
- **R4 手势与键盘留在应用**：应用自己监听按键并 `dispatch(command)`，包只暴露命令。

**多展示面（推荐）**：同一份播放器要在多处布局间切换（弹窗 / 小窗 / 播放页 / 嵌入页）时，**不要让每个布局各自渲染 `<video>/<audio>`** —— 元素重建会重缓冲、丢缓冲区间、打断双元素对齐。做法是元素**创建一次、attach 一次**，每个布局只渲染一个宿主容器，把同一个元素搬进去（`appendChild`）；搬移正在播放的媒体元素不会暂停 / 重置 / 重缓冲。两条必须自己保证的不变量：无主时把元素停泊在文档内的隐藏容器；`detach` / 交还时做身份校验。

## §7 变体切换与装载语义

**位置映射策略**（`options.variantPosition`，默认 `reset`）：

- `reset`：切到新变体从 0 开始（`0` 也会落位 —— 否则元素停在旧位置）；
- `identity`：位置数字不变；
- `offsetMap`：按 `variant.timeline.offset` 换算（`全局时间 = 位置 + offset(from)`；`位置 = 全局时间 − offset(to)`）；任一变体缺 offset 时退化为 `reset`。

**切换中不撒谎**：`selectVariant` 置 `pendingVariant`，期间 `status` 保持切换前的稳定值（唯一例外：从 error 重试时变 `loading`），等待由正交的 `buffering` 表达；提交（新 master `canplay` 后）才发 `variantchange` 并换 `variant`；目标报错则清 pending、保留旧 variant、置 `error`。

**`load` 幂等，`reload` 强制**：

- `load(item, variant?)` 是声明式的：同一「条目 + 变体 + 媒体轨」已装载 → 不重装媒体，但用最新条目刷新元数据（`cues` / `label` / `aspectRatio` 等），不重置播放、不发 `sourcechange`。展示面切换会重挂载组件并再发一次相同的 `load`，幂等化让这一步不打断播放 —— 否则续播策略会对 `sourcechange` 回一个 seek，慢设备上表现为切面瞬间的 `waiting`。
- 媒体身份按轨道的 `kind + src` 判定：`label` / `cues` / `timeline` 不参与；`src` 变化（重新签名的 URL）算新媒体，仍会重装；`error` 态不算同一媒体（重复 `load` 视作重试）。
- 强制重装（错误重试、重新打开同一作品）用 `reload`。
- **装载完按意图补一次起播尝试**：重复装载同一「条目 + 变体 + 轨道」（`reload`）时元素既不会换 `src`、也不会再来 `canplay`，起播不能只靠媒体事件（否则表现为"点开后停在暂停"）。`applyLoad` 在发布 `sourcechange`（续播策略就在这一步 seek）**之后**按 `intent === "play"` 补一次 `group.play()`；`play()` 自身幂等（在播 / 未就绪 / 意图为 pause 时都是空操作）。

## §8 事件流与遥测

事件流（`subscribeEvents`）是行为数据与监控的**唯一出口**。遥测策略只需接上回调，**传输留在应用**：

```ts
const telemetry = attachTelemetryPolicy(player, {
  onEvent: (record) => { /* 落库 / 上报 / 打点 */ },
})
const stats = telemetry.stats() // playedMs / seekCount / bufferCount / followerBufferCount / blockedCount / maxDrift …
```

- 事件类型：`sourcechange`、`play` / `pause` / `playing`（带 `role`）、`waiting`（带 `role`）、`seeking` / `seeked`、`variantchange`、`ratechange`、`volumechange`、`texttrackchange`、`blocked`、`error`（带 `role`）、`ended`、`resync`（continuous 预留）、`heartbeat`。
- **卡顿归因**：`waiting.role` 标明卡的是哪条轨；统计拆 `bufferCount`（master = "播放真的停了"）与 `followerBufferCount`（画面跟不上）。`playCount` / `pauseCount` 只认 master。
- **`heartbeat` 是累计观看时长的正确载体**（不要用单点 `currentTime` 代替）：携带累计播放毫秒 `playedMs` 与主时钟位置 / 时长。
- **秒表怎么结算**：`playedMs` 是整个页面会话共用、只增不减的；"某条看了多久" = `当前读数 − 基准`。基准的四个对齐点：**装载**（`sourcechange.playedMs` 自带基准）、**心跳**（每拍读数）、**换条目**（`applyLoad` 自动补一拍 `flushHeartbeat()`）、**关播放面**（应用主动 `flushHeartbeat()`）。补拍不判 `status === "playing"`（结算恰恰发生在"已经不在播"之后），且幂等（读数没变，增量就是 0）。
- 续播、播放计数等"只认 master"的统计都靠 `role` 与主时钟时间轴。

## §9 续播策略

机制进包、**存储留应用**：

```ts
const resume = attachResumePolicy(player, {
  storage: createMemoryResumeStorage(), // 应用侧可换成 localStorage / 服务端实现
  isEnabled: () => resumeEnabled,       // 某些展示面不参与（嵌入页 / 后台预览）
})
resume.capture() // 应用在卸载/最小化前可主动补一次
```

- 游标按 `(itemId, variant)` 隔离：两个版本时间线不同，不跨版本续播；
- 进度 ≥ `completeRatio`（默认 0.95）视为看完，清除游标而不是"续播到结尾"；
- 存储只需实现 `ResumeStorage`（`get / set / delete`）：会话内用内存，跨会话 / 跨设备换成持久化实现即可，引擎与组件都不动；
- 不依赖 effect 声明顺序：位置在 `loadedmetadata` 时由 `MediaGroup` 落位；不读 loop 视频的 `currentTime`（快照的 `currentTime` 恒为 master 位置）。

## §10 测试与边界守卫

- **依赖注入的 `MediaAdapter`** → 状态机与输运同步引擎 **100% 纯单测**：`FakeMediaAdapter` 可编程地给出就绪时机、缓冲、拒绝 `play()`、`advance()`（模拟播放自然前进而不进入 `seeking`），`flushMediaEvents()` 排空微任务。
- **属性测试（fast-check）**：`src/testing/invariants/registry.ts` 是**唯一清单**（当前 13 条），每条不变量都在随机场景（200 轮，固定 seed 可复现）与固定场景下检查；`INVARIANTS.md` 由注册表生成，测试校验两者逐字一致。
- **follower 同步规则的属性测试**：`src/media/follower-sync.property.test.ts` 用独立的期望值公式验证 `planFollowerSync`（canplay 恒 no-op、settling 抑制、阈值两侧、loop 回绕不变性、非法输入不出 NaN）。
- **边界守卫**：`pnpm check:boundary`（见 §2）。
- 真实浏览器行为（自动播放策略、解码、搬移元素）不在这些 node 单测覆盖内：真实 Chrome 的 Playwright e2e 在 [`apps/demo/e2e/demo.spec.ts`](../../apps/demo/e2e/demo.spec.ts)（`pnpm test:e2e`，CI 的 `e2e` job 执行），覆盖无 seek storm 起播、播完后 seek + play 重启两轨、两种模拟卡顿的恢复对表、变体切换、scrub 拖动、375px 与键盘可达等关键流；demo 的契约与限制见 [`apps/demo/README.md`](../../apps/demo/README.md)。

## §11 follower 同步规则：canplay 寻址风暴与 settling 守卫

规则全部在 [`packages/player/src/media/follower-sync.ts`](../../packages/player/src/media/follower-sync.ts) 的纯函数 `planFollowerSync(trigger, snapshot)` 里；`MediaGroup` 只负责把两条轨读成快照、应用返回的命令。

| trigger | 行为 | 同点阈值 / 偏差阈值 |
| --- | --- | --- |
| `start`（主时钟 `playing`） | follower 未启动或已暂停 → 强制对齐；已在播 → 走被动对表 | 0.05s / 0.15s |
| `follower-playing`（follower 自己的 `playing`） | 已启动、非 settling、双方都在向前播且未在 seek、`readyState ≥ 3` 时被动对表 | 0.15s |
| `seek`（主时钟 `seeked` / 起播）与 `follower-loadedmetadata` | 强制对齐（每个源一次） | 0.05s |
| `follower-canplay` | **永不对齐**（no-op） | — |

**为什么 `follower-canplay` 是 no-op（寻址风暴）**：`canplay` 在**每一次** seek 完成后都会触发。在它的回调里写 `currentTime` 会发起下一次 seek，下一次 seek 又送来下一个 `canplay` —— 一个停不下来的寻址循环。此时 follower 的 `currentTime` 几乎不前进而主时钟还在走：**画面冻住，声音继续**（歌词照走）。对齐因此必须是事件驱动且有限的：显式同步点强制对齐，播放恢复帧按阈值被动对表，`canplay` 只允许做一件事 —— 当 master 在播、follower 却停着时**重试 `play()`，绝不 seek**（起播被拒 / 被打断不能把画面永远晾着）。

**settling 守卫**：输运层每写一次 follower seek 就置 `followerSettling`。慢的（未缓冲的）seek 要等主时钟已经往前走了一段之后才送来 `playing` 帧；若在这一帧上做被动对表，会立刻再发起一次 seek —— 被动对表把自己重新武装成周期性对齐循环。规则：

- 已缓冲的 seek 以 `seeked` 结束、**没有** `playing` 事件 → 没有观察到卡顿时，`seeked` **立即释放**守卫（守卫不会卡死）；
- seek 之后 follower 报过 `waiting` / `stalled` → 守卫保持到它的下一个 `playing` 帧；那一帧跳过被动对表，随后才允许按 0.15s 阈值恢复对表；
- 守卫在 load / pause / ended / error 时复位；`group.followerSettling` 暴露给调试与监控。

**其余规则**：

- 强制对齐在 follower 已在目标 0.05s 内时不写 `currentTime` —— **哪怕另一笔 seek 还在路上**（同一目标的重复写入只会把它取消重来）；不同的强制目标会取代在途 seek。
- 任何 trigger 都不得 seek 主时钟。
- follower 的 `error` 非致命：错误只进 `group.followerError`，不写顶层 `error` / `status`；清掉 follower 生命周期标志，音频主时钟继续播，UI 可据此退回"纯音频"。
- `timeupdate` 只更新读数，**不是**对表触发器（不做轮询）。

## §12 输运边界：元素"不用动"或"该有人叫停"的时候

协议只覆盖"元素真的动起来"的路径；下面几种边界都出过真实用户可见的问题：

1. **master `ended` = 作品结束，两端一起停**。`ended` 只把意图落到 pause，而完整版的视觉轨是 `loop` 轨 —— 没人叫停就会一直转（"控件说播完了，画面还在动"）。内核在 master 的 `ended` 信号上直接停两端（放在通知之前，这一次快照就必须是"已经停了"的样子）。播不播下一条是应用的事。
2. **同点 seek（目标 == 当前位置）**。浏览器对没改变位置的 `currentTime` 赋值**不发** `seeking` / `seeked`；照标准路径走，transport 会停在"等一个永远不来的事件"上（续播游标正好等于当前位置时就表现为不恢复）。判定口径：**相差 ≤ 0.05s 且没有另一次 seek 在路上**（读只读端口 `seeking`）→ 直接发一条 `seeked` 信号让状态机收尾，不暂停元素、不等事件。
3. **`play()` 被拒 ≠ 资源失败**。三类归因：`NotAllowedError` → `blocked`（一等状态，UI 提示点击播放）；`AbortError` → **命令取代命令**（起播凭据还没兑现就被我们自己 pause / seek / 换源作废），不改状态、不发错误事件，且**不撤起播意图**（否则 seek 第一拍的 pause 会把"要继续播"的意图顺手撤掉，`seeked` 后不再恢复）；其余才是致命 `error`。
4. **`reload` 没有新 `canplay`**：见 §7 的"装载完按意图补一次起播尝试"。
5. **`detach` / 卸载**：元素离开会话就停（否则重叠挂载期间会出现两份声音）；卸载主时钟前记下最后位置（供时长结算 / 续播捕获）。
