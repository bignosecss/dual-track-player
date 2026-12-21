# 双轨播放：当完整音频是主时钟，视频怎么跟

## 1. 引子：同一个作品，两个版本，一个播放器

我在一个内容作品同时提供两个版本的播放器上，遇到了一个看起来简单、实际上很容易在真实浏览器里翻车的问题。同一个作品有两个可切换的版本：剪辑版是一条带声音的完整视频，画面、声音、时间轴都在同一个媒体元素里；完整版则是另一套组装方式——完整音频承担时间轴、进度、状态和唯一的声音来源，而用户看到的画面，是一段静音、循环的剪辑视频，作为视觉从轨跟着音频走。

| 版本 | 主时钟（master） | 从轨（follower） | 声音来源 |
| --- | --- | --- | --- |
| 剪辑版（edited） | 单个视频元素：画面、声音、时间轴 | 无 | 视频元素 |
| 完整版（complete） | 完整音频元素：时间轴、进度、状态、唯一声音 | 剪辑视频：静音、循环的纯视觉轨 | 音频元素 |

最先要回答的问题不是“怎么写同步代码”，而是“为什么不能合成一个文件”。在内容管线里，完整音频与剪辑视频本来就是分开产出的对象：两个版本各有各的素材与时间轴，剪辑版需要完整的音画成片，完整版需要把完整音频放进来、同时复用剪辑画面做视觉呈现。重新合成一个文件会同时丢掉两件事：两个版本一键切换的能力，以及后续独立替换素材的余地。于是完整版从一开始就注定要在页面上同时存在两个媒体元素。

朴素的解法通常有两种，而两种都会在真实浏览器里出问题。第一种是让两个元素各自 `play()`、各自 `pause()`、各自响应进度条：浏览器不会替你对齐两条轨，两个时钟独立推进，误差会积累，更麻烦的是卡顿、缓冲恢复、错误、结束这些状态没有唯一权威，哪一端先恢复、哪一端该停，全靠事件到达顺序碰运气。第二种更隐蔽：在视觉轨的 `canplay` 事件里写 `currentTime`，把它对齐到主时钟的当前位置。`canplay` 会在每一次 seek 完成后再次触发，于是写 `currentTime` 发起下一次 seek，下一次 seek 又送来下一个 `canplay`——一个停不下来的寻址循环（seek loop），画面冻住，声音却继续播放。

这篇文章要回答的就是：为什么这个问题应当被定义成“输运状态同步（transport sync）”而不是逐帧唇音同步（lip-sync）；一个不依赖业务与 UI 的内核如何用单向状态流、主时钟选举与唯一快照组织两条轨；起播、暂停、seek、拖动预览、恢复对表各自的协议是什么；早期实现如何踩进 `canplay` 寻址风暴（seek storm）与慢 seek 自我重武装的坑，又怎样用 settling 守卫收口；最后，如何把这些规则写成属性测试与不变量，并用真实 Chrome 的端到端测试与脱敏 demo 验证。

![完整版在 1440×900 桌面视口下播放：调试面板显示 status=playing、master=audio、follower=visual、drift=+0.046 s，三个健康度标志均为 false](assets/complete-desktop.png)

图 1：完整版在桌面视口（1440×900）下播放。调试面板里最值得看的是 `status=playing`、`master=audio`、`follower=visual`、`drift=+0.046 s`，以及 `buffering`、`followerBuffering`、`followerSettling` 三个正交标志都为 `false`；画面上的烧录时间码 `LOOP 1.93s` / `FRAME 058` 可与音频时间对照。

## 2. 关键降级：这不是唇音同步，是输运状态同步

做音画同步的第一反应往往是 A/V lip-sync（唇音同步）：要求口型与声音逐帧对齐，误差通常要压到 40ms 以内。但完整版面对的并不是这个问题。作为从轨的视频是静音、循环、时长与完整版音频本来就不同的装饰轨：它的内容不承担与音频逐帧对应的口型或动作，只承担“画面在跟着声音的进度走”这个观感任务。它的时间轴映射因此可以写成一句非常朴素的话：`masterTime % followerDuration`。

这个取模映射意味着，从轨不是第二条独立时间轴，而只是主时钟位置在循环片段上的一个投影。问题随之从“逐帧对齐”降级成**输运状态同步**（transport sync）：play、pause、seek、缓冲、错误、结束这些输运状态只有一个权威来源，也就是主时钟；从轨只接收由这个权威派生出来的对齐命令。这一步降级很关键，它把难题变成了一个有限状态机问题——播放状态由主时钟唯一决定，从轨的生命周期只是“什么时候该落位、什么时候不该动”的有限规则集合。后面所有阈值都只服务于观感（别平白让画面抖一下），而不是唇音同步的精度指标。

循环轨的偏差计算同样不能按普通时间轴处理。设循环片段时长 10 秒，从轨刚回绕到 0.02 秒，而主时钟对应的目标位置是 9.98 秒：直接相减会得到接近 10 秒的偏差，但两者在循环时间轴上其实只差 40ms。因此偏差要用**循环最短距离**计算：先把差值对周期取模，再折到半周期范围内。没有这一步，每一圈回绕点都会触发一次假对表，画面每隔一个循环就无意义地 seek 抖一下。

这里也要如实交代边界：当前实现只走 transport 同步路径（`PlayerOptions` 尚无 `syncMode` 选项），也就是适配循环从轨的事件驱动输运同步，规则集中在纯函数 `planFollowerSync` 里。设计上还预留了 continuous 同步模式，但当前没有实现、也不会产生 `resync` 事件：它面向未来非循环的长视频源，设想是偏差小于 0.15s 不动、0.15–1s 用从轨 `playbackRate` 微调、大于 1s 或在 seek、缓冲、`visibilitychange` 之后硬落位，每次纠正发 `resync` 事件。现在不做它，是因为现有从轨是循环装饰视频，两端同速率时取模映射天然成立；为了追逐几毫秒的偏差去连续微调一个循环片段的播放速率，既增加抖动风险，也没有用户可见的收益。等真的出现“从轨是几分钟长的非循环视频、需要长期保持画面跟得上”的素材时，这套预留才有意义。同样，非循环 follower、超过两条轨的同步以及逐帧唇音同步都不在当前范围内。

## 3. 早期实现踩过的坑

这一节只写有证据的机理：来自仓库里的设计文档、决策记录与测试用例，以及早期生产实现的回归现象（早期生产代码库是私有的，不在本公开仓库；本文只做匿名转述，不引用其代码，也不补写无法证实的细节）。这些坑基本都指向同一个教训：两条媒体元素的联动里，最危险的不是“没有同步”，而是“同步规则本身被浏览器的事件反馈重新触发”。

**在 `canplay` 里对齐引发寻址风暴。** `canplay` 是“可以开始播放”的就绪信号，它在每一次 seek 完成后都会再次触发。如果在它的处理函数里读取主时钟位置并写从轨的 `currentTime`，这次赋值会发起一次新的 seek，新 seek 完成后浏览器又送来下一个 `canplay`，于是形成寻址循环。此时从轨的 `currentTime` 几乎不向前推进，而音频主时钟还在正常走，用户看到的现象就是画面冻住、声音继续。仓库的设计文档 §11、同步规则的 Agent Note 以及 `packages/player/src/media/group.test.ts` 里“follower 的 canplay 永不对齐”的用例都记录并钉住了这条规则；早期生产实现的回归测试也把这条钉成回归：重复的 `canplay` 过去会每次都重新对齐并 seek 从轨，每次 seek 又触发下一个 `canplay`，形成无尽循环。

**慢 seek 后的第一帧 `playing` 把被动对表重新武装成周期循环。** 这是第二个更隐蔽的反馈环。输运层自己给从轨下了一次 seek，但目标位置尚未缓冲，浏览器会先报 `waiting` 或 `stalled`，等数据到了才姗姗来迟地送来一帧 `playing`。此时主时钟已经往前走了一段，从轨还停在旧目标附近，偏差超过 0.15s 阈值。如果在这一帧上立刻执行被动对表，就会再发起一次 seek；新 seek 又可能进入未缓冲区域，再次卡顿、再次恢复——被动对表就变成了周期性的对齐循环。设计文档 §11 与 Agent Note 把这条列为 settling 守卫的直接动机，`group.test.ts` 里“卡顿过的 seek：守卫保持到恢复的 `playing` 帧（该帧跳过对表），下一帧才可对表”就是对应回归。

**主时钟播完，循环视觉轨还在转。** `ended` 事件到来时，如果只把播放意图落到暂停，状态机确实不再认为在播，但视觉轨是带 `loop` 的视频元素，没人叫停它就会一直自转。用户看到的就是“进度条和状态都说播完了，画面还在动”。内核因此在主时钟的 `ended` 信号上直接同时停掉两端，并且放在快照通知之前执行，保证这一次快照呈现的就是“已经停了”的样子；`player.test.ts` 里“音频 ended → 视觉轨也停（loop 轨不再自转）”覆盖了这条边界。

**同点 seek 浏览器不发事件，transport 卡死。** 当目标位置与元素当前位置相同，浏览器对没有改变位置的 `currentTime` 赋值不会发 `seeking` / `seeked`。如果照标准 seek 路径走，transport 会停在“等 `seeked` 恢复”这一步，等一个永远不来的事件。真实场景里，续播游标恰好等于当前位置、或者用户在当前位置再点一次进度条，都会触发这个边界。内核的判定口径是：主时钟不在 seek 中，且目标与当前位置相差不超过 0.05s，就直接发一条 `seeked` 信号让状态机收尾，不暂停元素、不等浏览器事件。相关回归见 `group.test.ts` 的“同点 seek”和 `player.test.ts` 的“续播落点正好等于当前位置”。

**`play()` 被拒的 `AbortError` 被误判成错误，还顺手撤掉起播意图。** 浏览器的 `play()` 返回 Promise，被拒绝时可能是三类原因。`NotAllowedError` 是自动播放策略拦截，应当成为一等状态 `blocked` 并提示用户点击播放；`AbortError` 表示这次起播凭据还没兑现就被后续命令（我们自己的 pause、seek 或换源）取代了，元素与资源都没有问题，属于“命令取代命令”；其余拒绝才是真正的起播失败。早期实现把 `AbortError` 当成资源失败，UI 会弹出“资源加载失败”，可画面其实还能播。更糟的是，如果在 `play()` 被拒时一律撤掉起播意图，那么 seek 协议第一拍主动暂停元素时产生的 `AbortError` 会把“要继续播”的意图顺手清掉，`seeked` 之后 transport 再也不会恢复播放。现在三类拒绝分别归到 `autoplay-blocked`、`superseded` 与 `failed`，只有前两类之外的拒绝才报错，且 `AbortError` 不撤意图；`group.test.ts` 中“起播凭据被自己打断（AbortError）→ 不撤起播意图”和 `player.test.ts` 中“连点空格 + 方向键 seek 之后：不是 error，且 seek 收尾后仍按意图恢复播放”都是这条回归。

**其他从生产实现里沉淀下来的边界。** 早期实现还出现过几类与主从状态流直接相关的问题：一是把 `play` 事件（只是发出播放请求）当成 `playing`（第一帧真正开始渲染），在数据还没到的缓冲空窗里就把状态翻成播放中、把封面和加载指示提前藏掉；二是状态存储的每次无关派发都去调用元素命令，元素短暂暂停期间被反复重新 `play()`，快速操作又叠加多个 `play()` Promise，被取代的请求不断抛 `AbortError`，表现为播放/暂停闪烁；三是晚到的 `canplay` 把用户已经显式暂停的作品重新拉起；四是重复装载同一媒体时重置状态并重发 `sourcechange`，续播策略立刻回一个 seek，展示面切换瞬间出现 `waiting` 与重缓冲；五是强制重载同一媒体时没有新的 `canplay`，起播只靠媒体事件驱动，结果点开同一作品后停在暂停态。这些问题分别对应到当前内核的意图与命令分离、`load` 幂等与 `reload` 强制重装、装载后按意图补一次起播尝试等设计，在后面的架构与测试章节会看到它们的落点。

## 4. 架构：单向状态流、主时钟选举与唯一快照

内核的所有规则建立在一条单向环上：

```text
媒体元素 ──事件──▶ MediaGroup ──信号──▶ PlayerMachine ──▶ PlayerSnapshot ──▶ UI
                     ▲                      │
                     └─────── dispatch(command) ◀────────────── UI（唯一写入口）
```

媒体元素只读地产生事件；只有 core 写状态；UI 只通过 `dispatch(command)` 写、只读 `PlayerSnapshot` 或 `subscribePosition`。这个分层拆成几个职责非常清楚的部分。`MediaAdapter` 是媒体元素的最小结构化接口，原生 `<video>` / `<audio>` 由 DOM 适配器包装，测试里换成可编程的 `FakeMediaAdapter`，内核逻辑本身不依赖 DOM。`MediaGroup` 是唯一直接操作媒体元素的地方：它负责给当前变体的轨道赋 `src`、设定静音/循环/速率等属性、执行起播/暂停/seek、读取媒体真相，并在事件到来时发出信号。`PlayerMachine` 只持有意图与离散状态（当前条目、当前变体、待切换变体、播放意图、是否播过、是否已结束、是否在 seek、是否在拖动、缓冲、被拒、错误等），不保存位置、时长、缓冲区间、音量、就绪这些媒体真相——需要时一律现读 `MediaGroup.readings()`。`createPlayer` 负责把信号送进状态机、先刷新快照再发布事件，并处理命令入口。

这个结构里最重要的一条纪律是：**follower 元素的事件只进健康度与“恢复对表”，永不写快照的 `status`、`currentTime`、`blocked` 和顶层 `error`**。视觉轨卡了，只体现在 `group.followerBuffering`（“画面跟不上、声音还在走”），与顶层只看主时钟的 `buffering`（“播放真的停了”）正交；视觉轨解码报错，错误只进 `group.followerError`，音频主时钟继续播放，UI 可以选择退回纯音频；视觉轨的偏差、是否在 settling 守卫窗口里，分别进 `group.drift` 与 `group.followerSettling`。快照里的时间轴字段恒来自主时钟，状态 `status` 由 `statusOf()` 唯一派生，`buffering`、`seeking`、`scrubbing`、`blocked` 是与之正交的标志，不塞进状态枚举。

主时钟的选举完全由“当前变体的轨道集合里有没有 audio”决定，不交给业务配置：当前变体含 `audio` 轨时，audio 是 master、visual 是 follower；只含 visual 时，visual 是 master、没有 follower。这段规则在 `MediaGroup` 里只用了两个只读属性，短到可以完整贴出来：

```ts
// packages/player/src/media/group.ts
  get masterKind(): MediaKind | null {
    const kinds = this.requiredKinds()
    if (kinds.includes("audio")) return "audio"
    if (kinds.includes("visual")) return "visual"
    return null
  }

  get followerKind(): MediaKind | null {
    const master = this.masterKind
    if (!master) return null
    return (
      KINDS.find(
        (kind) => kind !== master && this.requiredKinds().includes(kind),
      ) ?? null
    )
  }
```

三个导出面把边界也划得很清楚：`core` 是零运行时依赖的 vanilla 内核与 DOM 端口工厂、遥测/续播两个策略；`react` 只提供数据订阅、命令派发与 ref 注入点（`MediaSlot` 是零样式裸元素绑定，没有任何 UI 组件）；`testing` 提供假适配器与不变量场景运行器。媒体属性策略（`muted`、`loop`、`preload`、`playsInline` 等）归 core 的 `PlayerOptions.media`，不由 JSX 传，避免 React 重渲染覆写内核的决定。元素支持动态 `attach` / `detach`，卸载带身份校验，重叠挂载时旧树不会夺走新树刚挂上的元素；多展示面场景把同一个正在播放的元素搬进不同宿主容器，不重建元素，避免重缓冲与打断对齐。装载语义上，`load` 是声明式的：同一「条目 + 变体 + 轨道」已装载就不重装媒体、不发 `sourcechange`（只刷新元数据）；`selectVariant` 在目标 master 就绪前保留 `pendingVariant` 并冻结旧 `status`，不提前改 `variant` 撒谎；需要强制重载（错误重试、重新打开）走 `reload`。包内禁止出现应用别名、耦合依赖、逃出包目录的相对导入、运行时依赖与业务标识符，由 `pnpm check:boundary` 机械扫描，守卫脚本在 `scripts/check-boundary.mjs`。

![切到剪辑版后的界面：variant=edited、master=visual、follower 显示为 —、drift=+0.000 s、duration=20.000 s](assets/edited-variant.png)

图 2：切到剪辑版后主时钟选举的结果。`variant=edited`、`master=visual`、`follower` 为空（界面显示「—」），`drift=+0.000 s`、`duration=20.000 s`；单个视频元素同时是画面、声音与时间轴。

## 5. 输运协议：起播、暂停、seek 与恢复对表

两条轨的联动被收拢成一张很小的协议表，所有命令最终都落到 `MediaGroup` 的几个方法上：

| 动作 | 协议 |
| --- | --- |
| 起播 | 等两端 `canplay` → **只调** `master.play()` → master `playing` 后按 `map(masterTime)` 对齐 follower 并调 `follower.play()` |
| 暂停 | 先 master（立即停声），后 follower |
| seek | 两端暂停 → 写 `master.currentTime` → 写 `follower.currentTime = map(target)` → 等 master `seeked` 后按起播协议恢复 |
| 同点 seek | 主时钟不在 seeking 且目标与当前位置相差 ≤ 0.05s → 不暂停元素，直接发一条 `seeked` 信号收尾 |
| 结束 | 主时钟 `ended` → 意图落到 pause 的同时停掉两端（含循环视觉轨） |
| 切变体 | 置 `pendingVariant`、`status` 不变 → 新 master `canplay` 后提交 `variant` 并发 `variantchange` → 起播协议 |

起播顺序刻意严格：必须等当前变体要求的轨都就绪，才调用主时钟的 `play()`；主时钟真正进入 `playing` 之后，才启动 follower，并且先对齐再 `play()`。这样音频是唯一先发声的元素，从轨不会抢跑。暂停顺序则反过来先主后从，确保停声是即时的。seek 之所以等 master 的 `seeked` 而不是等 `canplay`，是因为当目标落在已缓冲区间时浏览器不会再发 `canplay`，等它会把 transport 永久卡住；`seeked` 落位完成后再对齐 follower，然后按起播协议恢复两端，并且恢复时依然遵循先 master 后 follower 的起播顺序。seek 还有两个保护：metadata 尚未到达时先挂起目标位置，等 `loadedmetadata` 再落位；如果目标就是当前位置，走前面说的同点 seek 捷径，直接以 `seeked` 收尾。

拖动进度条的实时预览（live scrubbing）走三段式命令，而不是每个拖动 tick 都走完整 `seek`：`scrubStart` 记录拖动前是否在播并暂停两端，同时把意图落到 pause，不产生事件；`scrubTo` 做轻量落位，优先用 `fastSeek`（没有就回退到写 `currentTime`），不发 seek 事件，若上一笔 seek 还在路上就只记最新目标、等 `seeked` 后再落位，落位时把 follower 按取模位置一起挪过去；`scrubEnd` 才走一次正式 seek 并按拖动前的意图恢复播放，一次手势只产生一对 `seeking` / `seeked`；`scrubCancel` 处理“按下但没改值”的手势，不产生 seek 事件，直接恢复拖动前意图。若每个 tick 都走正式 seek，transport 会反复暂停再恢复，事件流里的 `seekCount` 会被放大，画面也会在 `seeked` 竞争里抖动。

什么时候允许移动 follower，由纯函数 `planFollowerSync(trigger, snapshot)` 统一决定。它只接收事件触发类型与一份从元素读出的快照，返回 `none` 或“seek 到某个时间”。共有五个 trigger：主时钟进入 `playing` 的 `start`；follower 自己进入 `playing` 的 `follower-playing`；主时钟显式落位的 `seek`（包括主时钟 `seeked`、起播与播完后重播）；follower 的 `loadedmetadata`；以及 follower 的 `canplay`。规则是：

| trigger | 行为 | 同点阈值 / 偏差阈值 |
| --- | --- | --- |
| `start`（主时钟 `playing`） | follower 未启动或已暂停 → 强制对齐；已在播 → 按被动对表处理 | 0.05s / 0.15s |
| `follower-playing`（follower 自己的 `playing`） | 已启动、非 settling、双方都在向前播且未在 seek、`readyState ≥ 3` 时被动对表 | 0.15s |
| `seek`（主时钟 `seeked` / 起播）与 `follower-loadedmetadata` | 强制对齐（每个源一次） | 0.05s |
| `follower-canplay` | **永不对齐**（no-op） | — |

实现本身短且没有副作用：

```ts
// packages/player/src/media/follower-sync.ts
export function planFollowerSync(
  trigger: FollowerSyncTrigger,
  snapshot: FollowerSyncSnapshot,
): FollowerSyncCommand {
  switch (trigger) {
    case "follower-canplay":
      return NO_COMMAND
    case "follower-playing":
      if (!snapshot.followerStarted || snapshot.followerSettling) {
        return NO_COMMAND
      }
      if (!canAlignPassively(snapshot)) return NO_COMMAND
      return alignCommand(snapshot, FOLLOWER_REALIGN_SECONDS)
    case "start": {
      const starting = !snapshot.followerStarted || snapshot.followerPaused
      if (starting) return alignCommand(snapshot, FOLLOWER_SAME_POSITION_SECONDS)
      if (snapshot.followerSettling) return NO_COMMAND
      if (!canAlignPassively(snapshot)) return NO_COMMAND
      return alignCommand(snapshot, FOLLOWER_REALIGN_SECONDS)
    }
    case "seek":
    case "follower-loadedmetadata":
      return alignCommand(snapshot, FOLLOWER_SAME_POSITION_SECONDS)
  }
}
```

两个阈值含义不同。强制对齐用于显式同步点，如果 follower 已经在目标位置 0.05s 以内就不写 `currentTime`，哪怕另一笔 seek 还在路上——同一目标的重复写入只会把它取消重来，不同的强制目标则会取代在途 seek。被动对表只发生在恢复帧上，偏差达到 0.15s 才落位；偏差小于 0.15s 不动，因为平白写一次 `currentTime` 会让画面多一次 seek、抖一下。被动对表还有前置条件：双方都在播放、follower 没有在 seek、`readyState` 至少到 `HAVE_FUTURE_DATA`（3），并且 follower 已经为当前这次主时钟播放启动过。`timeupdate` 只更新读数，绝不是对表触发器，内核里没有任何轮询对齐。速率方面两端始终同速率：follower 若保持 1× 而主时钟变成 2×，画面会持续掉队，只能靠恢复对表反复 seek，同速率才能让取模映射长期成立。最后一条铁律是：任何 trigger 都不得 seek 主时钟。

## 6. 事故复盘：canplay 寻址风暴与 settling 守卫

完整版上线后，最典型的一类反馈是“声音还在播，画面卡住不动了”。排查时打开调试面板会看到一个很诡异的组合：主时钟时间在稳定增长，状态是 `playing`，而视觉轨的 `currentTime` 几乎不前进，同时从轨反复收到 seek。根因链条正如第 3 节所述：从轨的 `canplay` 被当成了对齐时机；`canplay` 在每次 seek 完成后都会再来；在它的回调里写 `currentTime` 又发起下一次 seek，于是下一个 `canplay` 紧随其后。每完成一次 seek，元素刚有一点机会向前走，就立刻被写回另一个位置，画面因此冻住，而音频主时钟不受影响地继续走。

为什么“简单加个节流或防抖”不是答案？因为寻址风暴的驱动力是事件闭环本身：只要 `canplay` 仍然会写 `currentTime`，它就会制造下一次 seek，而下一次 seek 必然制造下一个 `canplay`。节流只是把循环周期从“立刻”拉长到“每隔 N 毫秒一次”，画面会变成周期性地跳而不是冻住；防抖想等 `canplay` 安静下来再对齐，可只要每次 seek 都产生新的 `canplay`，安静的那一刻永远不会到来；如果在定时器里对齐，又等于重新引入了一个轮询对齐器，与事件驱动、有限次对齐的目标背道而驰。正确的做法是把 trigger 分类：显式同步点（起播、seek、`loadedmetadata`、重播）可以强制对齐；播放恢复帧（主时钟或 follower 重新进入 `playing`）可以按阈值被动对表；`follower-canplay` 永远不对齐。这样 `canplay` 再也不能产生 seek，事件闭环被从规则上切断。

那 `canplay` 就什么都不做吗？也不是。从轨的 `play()` 可能因为起播被拒或被打断而失败，如果主时钟已经在播、从轨却停着，画面就会被永远晾着。因此在 `canplay` 里唯一允许的动作是：当主时钟在播、follower 已启动且确实处于暂停时，重试一次 `follower.play()`——**只重试播放，绝不 seek**。内核里 `canplay` 的整个处理分支（包含这唯一允许的重试）短得一眼能看完：

```ts
// packages/player/src/media/group.ts
      case "canplay":
        slot.ready = true
        this.emit({ type: "ready", kind })
        this.applyPendingPosition()
        if (!isMaster) {
          // 共享规则：follower 的 canplay 永不对齐（`follower-sync.ts`）。
          // 在 canplay 里写 currentTime 会发起下一次 seek，下一次 seek 又送来下一个
          // canplay —— 一个停不下来的寻址循环，画面冻住而主时钟继续走。
          this.syncFollower("follower-canplay")
        }
        // 任何一端就绪都要试一次起播：master 可能先于 follower 就绪，
        // "等两端 canplay"的要求由 tryStartMaster 内部统一判定。
        this.tryStartMaster()
        if (!isMaster) {
          // 但被拒/被打断的 follower.play() 不能把画面永远晾着：
          // 只重试播放，绝不 seek（主时钟在播、follower 已启动却停着时）。
          const master = this.masterAdapter()
          if (
            this.followerStarted &&
            master &&
            !master.paused &&
            adapter.paused
          ) {
            adapter.play().catch(() => {})
          }
        }
        return
```

第二个反馈环是慢 seek 的自我重武装。输运层每写一次 follower 的 `currentTime`（正式 seek、位置落位、拖动预览、同步命令落位都算），就置位 `followerSettling`；这表示“我们自己下了一笔 seek，还没落定”。随后分两条路径释放守卫。第一条：如果这笔 seek 已经缓冲好，浏览器会以 `seeked` 结束而不发 `playing`，那么收到 `seeked` 时就立即释放守卫——否则守卫会永远卡在置位状态，因为根本没有 `playing` 事件来释放它。第二条：如果 seek 之后 follower 报过 `waiting` 或 `stalled`，说明观察到了卡顿，`followerStalledSinceSeek` 被置位，守卫保持到 follower 的下一个 `playing` 帧；那一帧在 `planFollowerSync` 里被 settling 抑制、跳过被动对表，随后内核才复位守卫，下一帧起才允许按 0.15s 阈值恢复对表。守卫在 load、pause、ended、error、`emptied` 以及换源时复位。

```ts
// packages/player/src/media/group.ts
      case "seeked":
        if (!isMaster) {
          this.followerBuffering = false
          // 已缓冲的 seek 以 seeked 结束、不会有 playing：立即释放守卫，
          // 否则守卫会卡死。卡顿过的 seek 保持守卫，等它的恢复 playing 帧。
          if (this.followerSettling && !this.followerStalledSinceSeek) {
            this.followerSettling = false
          }
        }
```

守卫状态为什么放在 `MediaGroup` 而不是状态机？因为 `MediaGroup` 本来就是唯一操作元素、也唯一知道“这笔 seek 是输运层自己下的”的地方；状态机只持有意图与离散状态（比如主时钟的 `seeking`、`pendingVariant`），不应该知道元素级 seek 生命周期这种细节。同时 `followerSettling` 是调试与监控用的健康度信号，不是 UI 必须消费的顶层状态，所以它进入快照的 `group.followerSettling`，而不是塞进顶层标志。follower 的错误同样按健康度处理：错误进入 `group.followerError`，清掉 follower 生命周期标志，不写顶层 `error`、不把 `status` 改成 error，音频主时钟继续播放；这条由不变量 `status-error-iff` 与 `follower-error-isolation` 守住。

![点击「让画面卡一下」（demo 层模拟）后的卡顿中状态：followerBuffering=true、buffering=false、status=playing、drift=-0.745 s](assets/stall-follower.png)

图 3：点击「让画面卡一下」（demo 层的模拟卡顿：冻结元素播放并派发 `waiting`）约 0.84s 后的状态。画面轨自己的 `followerBuffering` 为 `true`，顶层 `buffering` 保持 `false`，`status` 仍是 `playing`，`drift=-0.745 s`；画面轨的 `LOOP 2.10s` / `FRAME 063` 停住，而调试面板的 `position=2.857`（音频元素约 2.89s）仍在推进。

![点击「让画面卡一下」恢复后的状态：followerBuffering=false、followerSettling=false、drift=-0.013 s、status=playing](assets/stall-recovery.png)

图 4：画面卡顿恢复后的对表结果。恢复的 `playing` 帧在守卫未置位时触发一次被动对表（`drift` 超过 0.15s 阈值 → 写入 follower seek 并短暂置位 `followerSettling`，这笔已缓冲的 seek 随后由 `seeked` 立即释放），`followerBuffering` 回到 `false`，`drift` 收敛到 `-0.013 s`；画面轨的 `LOOP 3.90s` 重新跟随音频时间，事件流顶部可见 follower 的 `waiting` 与恢复的 `playing`。

## 7. 属性测试：把规则变成可断言的性质

同步规则只有一个小纯函数，但它的输入组合很多：主时钟与从轨的暂停、seek、是否已启动、`readyState` 档位、是否处于 settling、循环时长与回绕位置、甚至非有限数值。单靠几个示例用例可以钉住已知事故，却很难证明“任意随机状态下都不出错”。这里用了两层属性测试（property-based testing，PBT）：一层针对 `planFollowerSync` 的纯函数属性，用 fast-check 生成任意快照与触发类型；另一层把整个播放器放进随机命令与媒体事件序列里，检查 13 条全局不变量。

`packages/player/src/media/follower-sync.property.test.ts` 里有 10 条属性测试，每条固定运行 120 轮（固定 seed，可复现），期望值由独立公式计算（直接在测试里写字面量 0.15s / 0.05s 阈值与本地循环距离函数），不复述生产实现。它们覆盖的性质是：

1. `follower-canplay` 永远返回 no-op，这是寻址/`canplay` 闭环的回归守卫。
2. `follower-playing` 只有在守卫条件全部满足（已启动、非 settling、双方未暂停、follower 未在 seek、`readyState ≥ 3`）且偏差达到 0.15s 时才对齐，否则不动。
3. settling 抑制被动对表：`follower-playing` 与已在播主时钟的 `start` 在 `followerSettling=true` 时都返回 no-op。
4. 慢 seek 只跳过它的第一帧恢复：settling 的第一帧不对齐，守卫释放后真正的卡顿恢复仍能按阈值对齐。
5. 对任意整数个循环周期保持回绕不变，并且 follower 已在目标附近时，即使它正在 seek 中，强制对齐也跳过写入。
6. 强制对齐（`seek` / `follower-loadedmetadata`）在已在 0.05s 内时不写，否则给出的目标落在 `[0, followerDuration)` 内并等于循环取模目标。
7. `start` 对未启动或已暂停的 follower 强制对齐（0.05s），对已在播的 follower 走被动阈值（0.15s）。
8. 模拟双轨同步前进、偏差始终小于 0.15s 的播放过程永远不触发纠正 seek。
9. 主时钟推进中夹杂任意突发批次的 `follower-canplay`，都不会驱动出 seek 命令。
10. 对 `NaN`、正负无穷、0、负数与小正数等非法输入组合，不输出带 `NaN` 的目标；时长非法时一律 no-op。

其中寻址风暴的回归守卫写出来只有几行：

```ts
// packages/player/src/media/follower-sync.property.test.ts
  it("never emits a command for follower canplay (the seek/canplay loop guard)", () => {
    assertProperty(
      fc.property(arbSnapshot, (snapshot) => {
        expect(planFollowerSync("follower-canplay", snapshot)).toEqual({ action: "none" });
      }),
    );
  });
```

第二层是 13 条全局不变量。`packages/player/src/testing/invariants/registry.ts` 是唯一事实来源，每条不变量都带 id、断言文本、破坏后的后果与一个检查函数；`invariants.test.ts` 在固定场景与 fast-check 随机场景（200 轮，固定 seed，可用环境变量覆盖）下运行，并要求每条不变量至少被触发一次，最后校验生成的 `packages/player/INVARIANTS.md` 与注册表逐字一致。随机场景由 `scenario.ts` 生成一段物理上可能的“命令 + 媒体事件”序列，通过 `FakeMediaAdapter` 驱动整个播放器；假适配器的 `advance(time)` 专门模拟“元素播放自然前进而不进入 seeking”，因为被动对表要求 follower 不在 seeking 中，直接写 `currentTime` 会把它标记成 seeking。13 条不变量是：

| ID | 保证的性质 |
| --- | --- |
| `master-election` | 主从选举由元素实际装载的轨决定：含 audio 时 master 恒为 audio、follower 为 visual；只含 visual 时 master 为 visual、follower 为 null；装载轨集合始终对应当前条目的某个变体 |
| `status-error-iff` | `status` 为 error 当且仅当快照带顶层 `error`；follower 错误只出现在 `group.followerError` |
| `snapshot-single-source` | 快照的 `currentTime` 恒等于当前 master 适配器的 `currentTime`，没有 master 时两者都为 0 |
| `position-within-duration` | 位置有限且始终在 `[0, duration]` 内，`duration` 非空时也有限 |
| `seeking-pairs` | 每个 `seeked` 都对应一条更早且未闭合的 `seeking`，不允许无主的 `seeked` |
| `scrub-protocol` | 拖动三段式只发一对 seek 事件：`scrubStart` 改变 `scrubbing` 且不发事件，`scrubTo` 不改快照不发事件，`scrubEnd` 恰好一条 `seeking`（同点可同步跟一条 `seeked`），`scrubCancel` 不发 seek 事件 |
| `load-idempotency` | 同媒体重复 `load` 不发 `sourcechange`；换条目、换变体、`reload` 必发一条且 `itemId` 指向新条目 |
| `follower-error-isolation` | follower 报错时 `status` 与顶层 `error` 保持原值，只写 `group.followerError`；master 报错才使 `status` 为 error |
| `follower-canplay-noop` | follower 收到 `canplay` 的一步里，它的 `currentTime` 与快照 `group.followerSettling` 都不变 |
| `follower-seek-settling` | 输运层每次改写 follower 位置后 `group.followerSettling` 必为真，守卫只由 follower `seeked`（未卡顿）或恢复 `playing` 帧释放 |
| `variant-switch-freeze` | `pendingVariant` 非空期间 `status` 保持切换前的稳定值（仅 error 重试时变 loading），且 pending 不会被静默清除 |
| `heartbeat-on-demand` | 已装载变体时 `flushHeartbeat` 恰好产生一条 `heartbeat`，未装载时零条；`playedMs` 非负且不递减，位置在时长范围内 |
| `media-config-bounds` | 音量在 `[0,1]`、速率在 `[0.25,4]`，`volumeLevel` 由音量与静音唯一决定，所有适配器与快照一致，follower 恒为静音 |

模型之外的最后一层是真实 Chrome 的 Playwright 端到端测试（e2e）。属性测试验证的是规则模型，无法证明真实浏览器里的解码、自动播放策略、元素搬移与布局；e2e 在真实 Chrome 里覆盖关键用户流：完整版播放期间没有 seek storm；播完后 seek 回起点再点播放能让两轨一起重启；两种故障注入（卡住声音、卡住画面）的观测与恢复对表；变体切换时的 master 选举；调试面板与事件流；指针拖动进度条走 scrub 三段式（一次手势只产生一对 seeking/seeked）；画面卡顿期间暂停后恢复计时不会把画面偷偷拉起；声音卡顿期间暂停同样收口（demo 面板按显示语义掩码 `buffering`，内核位在下次 `playing` 清零）；指针在滑块外释放仍结束拖动；以及 375px 宽度下没有横向滚动、键盘可操作。内核包自身现有 146 个测试（8 个测试文件），其中 10 条 fast-check 同步属性测试每条 `numRuns: 120`、`seed: 20261206`，13 条 PBT 不变量随机场景 `numRuns: 200`、`seed: 20261104`；demo 另有 15 个单测（4 个测试文件：`demo-item`、`event-log`、`fault-injection`、`format`）；Playwright e2e 在真实 Chrome 上实际执行 10 条用例（`workers: 1`、`retries: 0`，无 skip），每条用例同时收集 `pageerror`、`console.error`、失败请求与 HTTP ≥ 400 并断言为空。

## 8. 验证了什么、没做什么，以及怎么上手

现在可以把证据摊开来看。代码与文档在公开仓库 [bignosecss/dual-track-player](https://github.com/bignosecss/dual-track-player)，脱敏 demo 部署在 [https://bignosecss.github.io/dual-track-player/](https://bignosecss.github.io/dual-track-player/)，在线交互架构图部署在 [https://bignosecss.github.io/dual-track-player/architecture/index.html](https://bignosecss.github.io/dual-track-player/architecture/index.html)。仓库里也有一张自包含的活架构图页面 [`docs/architecture/index.html`](../architecture/index.html)，支持 Auto / Light / Dark 主题切换、暂停动画与 reduced motion；动画是 10 秒无缝循环的等距（isometric）图，hold 段为 5.4–7.7 秒（静态导出取第 5.7 秒那一帧），导出文件位于 `docs/architecture/exports/`。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../architecture/exports/dual-track-player-architecture-loop-dark.gif" />
  <img src="../architecture/exports/dual-track-player-architecture-loop-light.gif" alt="dual-track-player 活架构图：8 个等距部件沿 demo UI → react bindings → core · createPlayer → MediaGroup 与 planFollowerSync → audio · master / video · follower → testing & boundary 排列，三枚 accent 光点分别走 command、受守卫的 follower seek 与事件/快照回流" width="880" />
</picture>

图 5：dual-track-player 的活架构图。八个部件沿 x 轴排列：demo UI → react bindings → core · createPlayer → MediaGroup（连同纯函数平板 planFollowerSync）→ audio · master / video · follower → testing & boundary；三枚 accent 光点分别走 command（demo UI → MediaGroup）、受守卫的 follower seek（planFollowerSync → video）与事件/快照回流（右端 U 形弯 → demo UI）。静态导出可在 `docs/architecture/exports/dual-track-player-architecture-light.png` 或 `-dark.png` 查看，交互版本可在仓库的 [`docs/architecture/index.html`](../architecture/index.html) 与在线页打开。

![点击「让声音卡一下」（demo 层模拟）后的卡顿中状态：buffering=true、status=playing、drift=+0.410 s、followerBuffering=false](assets/stall-master.png)

图 6：点击「让声音卡一下」（同样为 demo 层模拟）约 0.69s 后，主时钟缓冲标志 `buffering` 变为 `true`，`status` 保持 `playing`，`drift=+0.410 s`；此时画面轨仍在前进（`followerBuffering=false`）。恢复后主时钟的 `playing` 帧触发恢复对表，`drift` 回到 `-0.009 s`。

![375×812 移动视口下的完整版界面：无横向滚动，页头、播放舞台、传输控件与变体切换按窄屏重排](assets/mobile-375.png)

图 7：375×812 移动视口下的完整版界面。页面宽度与视口一致（`scrollWidth=375`，无横向滚动），页头、播放舞台、播放/静音按钮、进度条与变体切换按窄屏重排；调试面板与故障注入区在下方继续滚动。

验证清单上，`pnpm check`（lint + boundary + sanitize + typecheck + test）全部通过：内核 146 个测试（8 个文件）中包含 10 条 fast-check 同步属性测试（每条 `numRuns: 120`、`seed: 20261206`）与 13 条 PBT 不变量（`numRuns: 200`、`seed: 20261104`，外加固定场景覆盖每条至少触发一次）；demo 15 个单测（4 个文件）通过；`pnpm test:e2e` 在真实 Chrome 上 10 条用例全部通过。架构图门禁里，`node --test docs/architecture/drawing.test.mjs` 15 条通过（8 条通用契约 + 7 条项目不变量），`node docs/architecture/build-page.mjs --check` 确认页面自包含且最新，`node docs/architecture/check-page.mjs` 通过 19 项真实 Chrome 交互检查，`node docs/architecture/render.mjs` 产出 SVG / PNG@1x@2x / MP4 / GIF 与 `exports/manifest.json`（`video: true`）。demo 的合成素材全部由脚本生成并入库（音轨与视频编码用 ffmpeg，烧录文字由 Swift/CoreText 逐帧渲染），完整版是 60.0s 音频主时钟加 8.0s 循环视觉轨（画面烧录帧号与秒数，肉眼可见 drift），剪辑版是 20.0s 单视频，三个媒体文件位于 `apps/demo/public/media/`，合计 1,703,019 bytes（约 1.62 MiB，低于 5 MB 上限）；`pnpm media:demo` 可在 macOS + Swift + ffmpeg 下重建。在线 demo 使用 Vite base `/dual-track-player/` 构建，避免子路径部署时资源 404；页面本身不依赖外部网络请求与第三方字体/音视频。

脱敏 demo 本身是一个 Vite + React 的工作台，界面使用「完整版 / 剪辑版」两个变体标签，并有两个故障注入按钮「让声音卡一下」「让画面卡一下」；调试面板实时展示 `status`、`master`、`follower`、`drift`、`buffering`、`followerBuffering`、`followerSettling` 等字段以及事件流，方便把前文的每一条规则直接对上眼睛看到的现象。demo 以 `autoPlay: false` 启动，由用户点击播放，避免首屏就出现自动播放被拒的噪声。

边界同样要说清楚。第一，属性测试验证的是规则模型，不验证真实解码器、网络抖动与浏览器编解码差异；`FakeMediaAdapter` 是内存模型，不是媒体引擎。第二，e2e 只在真实 Chrome 里覆盖关键流，不等于 Safari、Firefox 或所有移动设备的完整矩阵。第三，没有实现设计预留的 continuous 同步模式（当前没有 `syncMode` 选项）、非循环 follower、超过两条轨的同步，也不做逐帧唇音同步；`resync` 事件在当前版本里不会产生。第四，内核包是 source-first 的（`exports` 直接指向 `src/*.ts`，没有发布构建步骤），目前没有发布到 npm，也没有打 release tag；`react` 是可选 peer 依赖，整个内核零运行时依赖。第五，demo 只做中文界面与合成素材，不含后端、登录、遥测上报与多语言切换。第六，settling 守卫的置位瞬间与抑制路径由内核单测 `group.test.ts`、属性测试与不变量 `follower-seek-settling` 证明；真实 Chrome e2e 观测的是恢复后的稳定态（`followerSettling=false`、`drift` 收敛、恢复窗口 follower 的 seek 有界），以及拖动与暂停等真实交互。第七，截图里的两类卡顿是 demo 层的模拟：注入器在目标元素上冻结真实播放，并派发与真实缓冲欠载一致的 `waiting` → `playing` 信号序列（见 `apps/demo/README.md`）；真实网络抖动、解码错误与浏览器缓冲策略不在本文验证范围内。另外，内核快照的 `buffering` 位在 master `waiting` 后暂停时不会自行清零（冻结内核的既有边界）；demo 在 `status=paused` 时按显示语义把该指标掩码为 `false`（见 `apps/demo/README.md` 已知限制）。

本地运行只需要 Node 与 pnpm：

```sh
pnpm install
pnpm dev:demo            # 本地 demo：http://127.0.0.1:5173/dual-track-player/
pnpm check               # lint + 边界守卫 + 脱敏守卫 + typecheck + test
pnpm build:demo          # 生产构建 → apps/demo/dist（base /dual-track-player/）
pnpm test:e2e            # build + 真实 Chrome 的 Playwright e2e
pnpm media:demo          # 重建合成素材（需 macOS + Swift + ffmpeg；产物已入库）
```

想继续读设计细节，可以从 [内核设计文档](../design/kernel.md) 的 §1–§12 开始：§5 是输运协议，§11 是 follower 同步规则与 settling 守卫，§12 是边界情况清单。字段级规格在 [`packages/player/src/types.ts`](../../packages/player/src/types.ts)，不变量清单在 [`packages/player/INVARIANTS.md`](../../packages/player/INVARIANTS.md)，决策记录在 [`.agents/notes/implemented/2026-12-21-follower-sync-and-settling-guard.md`](../../.agents/notes/implemented/2026-12-21-follower-sync-and-settling-guard.md)。如果你也在做“一个作品多种媒体组合共用一个播放器”的事情，我最想分享的经验只有一句：先把主时钟选举和事件触发的边界定死，再去调阈值；很多看似需要防抖的问题，其实是规则本身被事件反馈重新触发了。
