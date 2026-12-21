<!-- 由 src/testing/invariants/registry.ts 生成，不要手改。 -->
<!-- 重写：pnpm --filter dual-track-player invariants:write -->

# Player 不变量（PBT 事实来源）

本文件是 `dual-track-player` 可断言性质的**唯一清单**。每一条都由
`src/testing/invariants/invariants.test.ts` 在随机场景（fast-check）与固定场景下检查；
新增、修改、删除断言只改注册表，然后跑一次生成命令，测试会校验两边逐字一致。

- 检查命令：`pnpm --filter dual-track-player test`
- 重新生成：`pnpm --filter dual-track-player invariants:write`
- 当前条数：13

| ID | 可断言的机制 | 破坏后的后果 |
| --- | --- | --- |
| `master-election` | **主从选举由元素实际装载的轨决定**：含 audio 时 master 恒为 audio、follower 为 visual；只含 visual 时 master 为 visual、follower 为 null；装载的轨集合始终对应当前条目的某个变体。 | 选错主时钟会让进度、时长、心跳全部跟着错的轨走；follower 判断错误会导致静音策略失效或画面不同步。 |
| `status-error-iff` | **status 为 error 当且仅当快照带 error**：每一拍都满足 (snapshot.status === "error") === (snapshot.error !== null)；follower 的错误只出现在 group.followerError，不写顶层 error 与 status。 | 两者不一致时 UI 要么永远不显示错误遮罩，要么在没有错误的正常播放上显示失败态。 |
| `snapshot-single-source` | **快照时间轴只来自 master**：snapshot.currentTime 恒等于当前 master 适配器的 currentTime；没有 master 时两者都为 0。 | 快照读错元素会让进度条跳变、续播位置错误、心跳时长统计失真。 |
| `position-within-duration` | **位置与时长始终落在可播范围内**：position 永远有限且 0 <= snapshot.currentTime <= snapshot.duration；duration 非 null 时同样有限。 | 越界位置会让进度条画到槽外、点击进度条落点错、部分浏览器直接抛错。 |
| `seeking-pairs` | **每次 seeked 都有未闭合的 seeking**：按时间顺序消费事件，每个 seeked 必须对应一条更早的、尚未闭合的 seeking；轨迹结束时允许留下未闭合的 seeking（落位还没兑现），但不允许出现无主的 seeked。 | 无主 seeked 意味着 transport 收尾了两次（或没开始时就被收尾），会重复恢复播放或让暂停状态错乱。 |
| `scrub-protocol` | **拖动三段式只产生一对 seek 事件**：scrubStart 使 scrubbing 由 false 变 true 且不发 seeking/seeked/play/pause；拖动中的 scrubTo 不改变快照、不发任何事件；scrubEnd 恰好发一条 seeking（同点落位可再同步跟一条 seeked）；scrubCancel 不发 seeking/seeked。 | 拖动 tick 若走正式 seek，telemetry 的 seekCount 会被放大，transport 在 seeked 竞争里抖动、播放反复暂停再恢复。 |
| `load-idempotency` | **同媒体 load 幂等，换媒体必发 sourcechange**：无错误时，load 相同的「条目 + 变体 + 轨」不发 sourcechange；换条目、换变体重新装载、reload 必发一条 sourcechange，且快照 itemId 指向装载的条目。 | 重复装载若重置播放，展示面重挂载会触发续播 seek 与瞬时重缓冲；换条目若漏发，埋点会把两条作品的播放时长串在一起。 |
| `follower-error-isolation` | **follower 错误不污染顶层状态**：follower 报错时 snapshot.status 与 before 相同、snapshot.error 保持在 before 的值（已有 master 错误也不被覆盖），错误只出现在 group.followerError；master 报错时 status 为 error 且 error 非 null。 | 画面轨的偶发错误若升级成致命错误，会把一次可恢复的视觉抖动变成整场播放失败。 |
| `follower-canplay-noop` | **follower 的 canplay 永不对齐**：follower 收到 canplay 的一步里，它的 currentTime 与快照 group.followerSettling 都不变：canplay 每次 seek 后都会再来，在它里面写 currentTime 会发起下一次 seek、再送来下一个 canplay —— 一个停不下来的寻址循环。 | 画面轨在 canplay 里自我寻址：currentTime 几乎不前进、画面冻住，而音频主时钟继续走。 |
| `follower-seek-settling` | **输运层每次改写 follower 位置都置 settling 守卫**：同一条 follower 轨、同一媒体源的相邻两步之间，只要输运层改写了 follower 的 currentTime（正式 seek、拖动预览、落位或恢复对表），该步结束后的快照 group.followerSettling 必为真；守卫只由 follower 的 seeked（未卡顿）或恢复的 playing 帧释放。 | 没有守卫时，一个慢（未缓冲）seek 完成后的第一帧 playing 会立刻再次对齐、又发起 seek —— 被动对表把自己重新武装成周期性的对齐循环。 |
| `variant-switch-freeze` | **切换中状态冻结，提交才换 variant**：pendingVariant 非 null 期间 status 保持切换前的稳定值（唯一例外：从 error 重试时变为 loading，因为 error 已被清空）；pending 可被新的 selectVariant 换目标；清除只有三种方式：提交（发一条 variantchange，variant 变为目标）、目标报错（清除 pending、variant 保持旧值、error 非 null）、或 load/reload；不会静默清除。 | 切换中状态若抖动，UI 会在 loading/playing 之间闪；静默清除 pending 会让界面永远等一个不会来的 variantchange。 |
| `heartbeat-on-demand` | **补拍心跳恰好一条且读数单调**：flushHeartbeat 在已装载变体时恰好产生一条 heartbeat（未装载时零条）；轨迹内所有 heartbeat/sourcechange 的 playedMs 非负且不递减；带 duration 的 heartbeat 满足 0 <= position <= duration。 | 多拍或少拍会让播放时长重复计算或漏结算；读数倒退会让应用侧算出负增量。 |
| `media-config-bounds` | **音量 / 速率 / 静音在边界内且两端一致**：snapshot.volume ∈ [0,1]、playbackRate ∈ [0.25,4]，volumeLevel 由 (volume, muted) 唯一决定；所有适配器的 volume 与快照一致，master/follower 的 playbackRate 与快照一致；follower 恒为静音，master 的 muted 与快照一致。 | 越界值会被浏览器拒绝或静默回退；两端速率不一致会让画面持续掉队，静音策略失效会让完整版出现双重声音。 |
