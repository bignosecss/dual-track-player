import { volumeLevelOf } from "../../core/derive"
import type { MediaKind, PlayerEvent } from "../../types"
import type { StepRecord, Trace } from "./scenario"

/**
 * 可断言的不变量注册表 —— **唯一事实来源**。
 *
 * 每条不变量都是"任意随机场景下都必须成立"的性质，不是某条用例的期望值。
 * `INVARIANTS.md` 由这里生成（`pnpm --filter dual-track-player invariants:write`），
 * 测试会校验文档与注册表逐字一致：改断言只改这里，不会出现文档与测试两套说法。
 */
interface Invariant {
  /** 稳定 id（文档锚点 / 失败信息前缀）。 */
  id: string
  title: string
  /** 可断言的性质本身（一句机制，不含"应该"这类模糊词）。 */
  statement: string
  /** 破坏后用户看到什么 / 哪个下游数据会错。 */
  consequence: string
  /**
   * 检查一段轨迹，返回**适用步数**（用于证明该不变量不是摆设）。
   * 违反时抛出带步号与动作的错误。
   */
  check(trace: Trace): number
}

class Violation extends Error {}

function fail(
  invariant: Invariant,
  index: number,
  step: StepRecord,
  message: string,
): never {
  throw new Violation(
    `[${invariant.id}] step ${index} ${describeAction(step.action)}: ${message}`,
  )
}

function describeAction(action: StepRecord["action"]): string {
  switch (action.type) {
    case "command":
      return `command ${JSON.stringify(action.command)}`
    case "ready":
      return `ready(${action.role})`
    case "seeked":
      return `seeked(${action.role})`
    case "canplay":
      return `canplay(${action.role})`
    case "media":
      return `media ${action.role}.${action.event}`
    case "error":
      return `error(${action.role}, code ${action.code})`
    case "rejectPlay":
      return `rejectPlay(${action.role}, ${action.value})`
  }
}

function eventsOf(step: StepRecord, type: PlayerEvent["type"]): PlayerEvent[] {
  return step.events.filter((event) => event.type === type)
}

function commandOf(step: StepRecord): string | null {
  return step.action.type === "command" ? step.action.command.type : null
}

/**
 * 从元素上**实际装载的轨**反推媒体组装的是哪个变体。
 *
 * 不能只看快照的 `pendingVariant ?? variant`：变体切换中目标 master 报错时，
 * 状态机会回退到旧 variant，而媒体组仍停在失败的目标上（应用需要显式回退）。
 * 主从选举的断言应当对"元素里真的装了什么"成立，而不是对快照投影成立。
 */
function loadedKinds(step: StepRecord): Set<MediaKind> | null {
  const loaded = (["visual", "audio"] as MediaKind[]).filter(
    (kind) => step.adapters[kind].src !== null,
  )
  if (loaded.length === 0) return null
  const key = (variantTracks: { kind: MediaKind; src: string }[]) =>
    variantTracks
      .map((track) => `${track.kind}:${track.src}`)
      .sort()
      .join("|")
  const actual = key(
    loaded.map((kind) => ({ kind, src: step.adapters[kind].src as string })),
  )
  const variant = step.item.variants.find(
    (candidate) => key(candidate.tracks) === actual,
  )
  // 装载的轨对不上当前条目的任何变体 = 换条目的中间态，跳过这一拍。
  return variant ? new Set(variant.tracks.map((track) => track.kind)) : null
}

function expectedRoles(kinds: Set<MediaKind>): {
  master: MediaKind | null
  follower: MediaKind | null
} {
  if (kinds.has("audio")) {
    return {
      master: "audio",
      follower: kinds.has("visual") ? "visual" : null,
    }
  }
  if (kinds.has("visual")) return { master: "visual", follower: null }
  return { master: null, follower: null }
}

const finite = (value: number): boolean => Number.isFinite(value)

// ── 注册表 ──────────────────────────────────────────────────

export const INVARIANTS: Invariant[] = [
  {
    id: "master-election",
    title: "主从选举由元素实际装载的轨决定",
    statement:
      "含 audio 时 master 恒为 audio、follower 为 visual；只含 visual 时 master 为 visual、follower 为 null；装载的轨集合始终对应当前条目的某个变体。",
    consequence:
      "选错主时钟会让进度、时长、心跳全部跟着错的轨走；follower 判断错误会导致静音策略失效或画面不同步。",
    check(trace) {
      let applicable = 0
      trace.steps.forEach((step, index) => {
        const kinds = loadedKinds(step)
        if (kinds === null || kinds.size === 0) return
        applicable += 1
        const expected = expectedRoles(kinds)
        if (step.after.group.master !== expected.master) {
          fail(
            this,
            index,
            step,
            `master 应为 ${expected.master}，实际 ${step.after.group.master}`,
          )
        }
        if (step.after.group.follower !== expected.follower) {
          fail(
            this,
            index,
            step,
            `follower 应为 ${expected.follower}，实际 ${step.after.group.follower}`,
          )
        }
      })
      return applicable
    },
  },
  {
    id: "status-error-iff",
    title: "status 为 error 当且仅当快照带 error",
    statement:
      '每一拍都满足 (snapshot.status === "error") === (snapshot.error !== null)；follower 的错误只出现在 group.followerError，不写顶层 error 与 status。',
    consequence:
      "两者不一致时 UI 要么永远不显示错误遮罩，要么在没有错误的正常播放上显示失败态。",
    check(trace) {
      let applicable = 0
      trace.steps.forEach((step, index) => {
        if (step.after.itemId === null) return
        applicable += 1
        const isErrorStatus = step.after.status === "error"
        const hasError = step.after.error !== null
        if (isErrorStatus !== hasError) {
          fail(
            this,
            index,
            step,
            `status=${step.after.status} 但 error=${JSON.stringify(step.after.error)}`,
          )
        }
      })
      return applicable
    },
  },
  {
    id: "snapshot-single-source",
    title: "快照时间轴只来自 master",
    statement:
      "snapshot.currentTime 恒等于当前 master 适配器的 currentTime；没有 master 时两者都为 0。",
    consequence: "快照读错元素会让进度条跳变、续播位置错误、心跳时长统计失真。",
    check(trace) {
      let applicable = 0
      trace.steps.forEach((step, index) => {
        if (step.after.itemId === null) return
        applicable += 1
        const master = step.after.group.master
        const actual = master ? step.adapters[master].currentTime : 0
        if (step.after.currentTime !== actual) {
          fail(
            this,
            index,
            step,
            `snapshot.currentTime=${step.after.currentTime}，master(${master}) 读数=${actual}`,
          )
        }
      })
      return applicable
    },
  },
  {
    id: "position-within-duration",
    title: "位置与时长始终落在可播范围内",
    statement:
      "position 永远有限且 0 <= snapshot.currentTime <= snapshot.duration；duration 非 null 时同样有限。",
    consequence:
      "越界位置会让进度条画到槽外、点击进度条落点错、部分浏览器直接抛错。",
    check(trace) {
      let applicable = 0
      trace.steps.forEach((step, index) => {
        if (step.after.itemId === null) return
        applicable += 1
        const { currentTime, duration } = step.after
        if (!finite(currentTime) || currentTime < 0) {
          fail(this, index, step, `currentTime=${currentTime}`)
        }
        if (duration !== null) {
          if (!finite(duration)) fail(this, index, step, `duration=${duration}`)
          if (currentTime > duration) {
            fail(
              this,
              index,
              step,
              `currentTime=${currentTime} > duration=${duration}`,
            )
          }
        }
      })
      return applicable
    },
  },
  {
    id: "seeking-pairs",
    title: "每次 seeked 都有未闭合的 seeking",
    statement:
      "按时间顺序消费事件，每个 seeked 必须对应一条更早的、尚未闭合的 seeking；轨迹结束时允许留下未闭合的 seeking（落位还没兑现），但不允许出现无主的 seeked。",
    consequence:
      "无主 seeked 意味着 transport 收尾了两次（或没开始时就被收尾），会重复恢复播放或让暂停状态错乱。",
    check(trace) {
      let open = 0
      let applicable = 0
      trace.steps.forEach((step, index) => {
        for (const event of step.events) {
          if (event.type === "seeking") {
            open += 1
            applicable += 1
            if (!finite(event.from) || !finite(event.to)) {
              fail(
                this,
                index,
                step,
                `seeking 含非有限值 ${JSON.stringify(event)}`,
              )
            }
          } else if (event.type === "seeked") {
            applicable += 1
            if (!finite(event.from) || !finite(event.to)) {
              fail(
                this,
                index,
                step,
                `seeked 含非有限值 ${JSON.stringify(event)}`,
              )
            }
            if (open === 0) {
              fail(
                this,
                index,
                step,
                `无主 seeked（from=${event.from} to=${event.to}）`,
              )
            }
            open -= 1
          }
        }
      })
      return applicable
    },
  },
  {
    id: "scrub-protocol",
    title: "拖动三段式只产生一对 seek 事件",
    statement:
      "scrubStart 使 scrubbing 由 false 变 true 且不发 seeking/seeked/play/pause；拖动中的 scrubTo 不改变快照、不发任何事件；scrubEnd 恰好发一条 seeking（同点落位可再同步跟一条 seeked）；scrubCancel 不发 seeking/seeked。",
    consequence:
      "拖动 tick 若走正式 seek，telemetry 的 seekCount 会被放大，transport 在 seeked 竞争里抖动、播放反复暂停再恢复。",
    check(trace) {
      let applicable = 0
      trace.steps.forEach((step, index) => {
        const command = commandOf(step)
        const was = step.before.scrubbing
        const is = step.after.scrubbing

        if (command === "scrubStart" && !was && is) {
          applicable += 1
          const noisy = step.events.filter((event) =>
            [
              "seeking",
              "seeked",
              "play",
              "pause",
              "waiting",
              "blocked",
            ].includes(event.type),
          )
          if (noisy.length > 0) {
            fail(
              this,
              index,
              step,
              `scrubStart 发出事件 ${noisy.map((event) => event.type).join(",")}`,
            )
          }
        }

        if (command === "scrubTo" && was && is) {
          applicable += 1
          if (step.events.length > 0) {
            fail(
              this,
              index,
              step,
              `scrubTo 发出事件 ${step.events.map((event) => event.type).join(",")}`,
            )
          }
        }

        if (command === "scrubEnd" && was) {
          applicable += 1
          const seeking = eventsOf(step, "seeking")
          const seeked = eventsOf(step, "seeked")
          if (seeking.length !== 1) {
            fail(
              this,
              index,
              step,
              `scrubEnd 应恰好一条 seeking，实际 ${seeking.length}`,
            )
          }
          if (seeked.length > 1) {
            fail(
              this,
              index,
              step,
              `scrubEnd 最多一条 seeked，实际 ${seeked.length}`,
            )
          }
          if (seeked.length === 1) {
            const start = seeking[0]
            const end = seeked[0]
            if (
              start.type === "seeking" &&
              end.type === "seeked" &&
              (start.from !== end.from || start.to !== end.to)
            ) {
              fail(
                this,
                index,
                step,
                `seeked ${end.from}->${end.to} 与 seeking ${start.from}->${start.to} 不一致`,
              )
            }
          }
        }

        if (command === "scrubCancel" && was) {
          applicable += 1
          const noisy = step.events.filter(
            (event) => event.type === "seeking" || event.type === "seeked",
          )
          if (noisy.length > 0) {
            fail(
              this,
              index,
              step,
              `scrubCancel 发出 ${noisy.map((event) => event.type).join(",")}`,
            )
          }
        }
      })
      return applicable
    },
  },
  {
    id: "load-idempotency",
    title: "同媒体 load 幂等，换媒体必发 sourcechange",
    statement:
      "无错误时，load 相同的「条目 + 变体 + 轨」不发 sourcechange；换条目、换变体重新装载、reload 必发一条 sourcechange，且快照 itemId 指向装载的条目。",
    consequence:
      "重复装载若重置播放，展示面重挂载会触发续播 seek 与瞬时重缓冲；换条目若漏发，埋点会把两条作品的播放时长串在一起。",
    check(trace) {
      let applicable = 0
      trace.steps.forEach((step, index) => {
        const command = commandOf(step)
        if (command === "loadSame" || command === "loadRefreshed") {
          if (
            step.before.error !== null ||
            step.before.variant === null ||
            step.before.itemId !== step.item.id
          ) {
            return
          }
          applicable += 1
          const changes = eventsOf(step, "sourcechange")
          if (changes.length !== 0) {
            fail(
              this,
              index,
              step,
              `${command} 不应发 sourcechange，实际 ${changes.length} 条`,
            )
          }
        }

        if (command === "loadOther") {
          applicable += 1
          const changes = eventsOf(step, "sourcechange")
          const changedItem = step.before.itemId !== step.item.id
          // 重复 load 同一条目的默认变体同样命中幂等；换条目、
          // 或当前停在非默认变体（这次会装载默认变体）才必须发事件。
          const idempotent =
            !changedItem &&
            step.before.error === null &&
            step.before.variant === step.item.defaultVariant
          const expected = idempotent ? 0 : 1
          if (changes.length !== expected) {
            fail(
              this,
              index,
              step,
              `loadOther 应发 ${expected} 条 sourcechange，实际 ${changes.length}`,
            )
          }
          if (step.after.itemId !== step.item.id) {
            fail(
              this,
              index,
              step,
              `快照 itemId=${step.after.itemId}，装载的是 ${step.item.id}`,
            )
          }
        }

        if (command === "reload" && step.before.variant !== null) {
          applicable += 1
          const changes = eventsOf(step, "sourcechange")
          if (changes.length !== 1) {
            fail(
              this,
              index,
              step,
              `reload 应发一条 sourcechange，实际 ${changes.length}`,
            )
          }
        }
      })
      return applicable
    },
  },
  {
    id: "follower-error-isolation",
    title: "follower 错误不污染顶层状态",
    statement:
      "follower 报错时 snapshot.status 与 before 相同、snapshot.error 保持在 before 的值（已有 master 错误也不被覆盖），错误只出现在 group.followerError；master 报错时 status 为 error 且 error 非 null。",
    consequence:
      "画面轨的偶发错误若升级成致命错误，会把一次可恢复的视觉抖动变成整场播放失败。",
    check(trace) {
      let applicable = 0
      trace.steps.forEach((step, index) => {
        if (step.action.type !== "error") return
        const role = step.action.role
        if (role === step.before.group.follower) {
          applicable += 1
          if (step.after.status !== step.before.status) {
            fail(
              this,
              index,
              step,
              `follower 报错改变了 status：${step.before.status} -> ${step.after.status}`,
            )
          }
          if (step.after.error !== step.before.error) {
            fail(
              this,
              index,
              step,
              `follower 报错改写了顶层 error：${JSON.stringify(step.after.error)}`,
            )
          }
          if (step.after.group.followerError === null) {
            fail(this, index, step, "follower 报错没有进入 group.followerError")
          }
        } else if (role === step.before.group.master) {
          applicable += 1
          if (step.after.status !== "error") {
            fail(this, index, step, `master 报错后 status=${step.after.status}`)
          }
          if (step.after.error === null) {
            fail(this, index, step, "master 报错后顶层 error 为 null")
          }
        }
      })
      return applicable
    },
  },
  {
    id: "follower-canplay-noop",
    title: "follower 的 canplay 永不对齐",
    statement:
      "follower 收到 canplay 的一步里，它的 currentTime 与快照 group.followerSettling 都不变：canplay 每次 seek 后都会再来，在它里面写 currentTime 会发起下一次 seek、再送来下一个 canplay —— 一个停不下来的寻址循环。",
    consequence:
      "画面轨在 canplay 里自我寻址：currentTime 几乎不前进、画面冻住，而音频主时钟继续走。",
    check(trace) {
      let applicable = 0
      trace.steps.forEach((step, index) => {
        if (step.action.type !== "canplay") return
        const previous = index > 0 ? trace.steps[index - 1] : undefined
        if (!previous) return
        const role = step.action.role
        if (role !== previous.after.group.follower) return
        if (step.after.group.follower !== role) return
        applicable += 1
        const before = previous.adapters[role]
        const after = step.adapters[role]
        if (after.currentTime !== before.currentTime) {
          fail(
            this,
            index,
            step,
            `follower canplay 改写了 currentTime：${before.currentTime} -> ${after.currentTime}`,
          )
        }
        if (
          step.after.group.followerSettling !==
          previous.after.group.followerSettling
        ) {
          fail(
            this,
            index,
            step,
            "follower canplay 改变了 settling 守卫（等同于发起或收尾了一次寻址）",
          )
        }
      })
      return applicable
    },
  },
  {
    id: "follower-seek-settling",
    title: "输运层每次改写 follower 位置都置 settling 守卫",
    statement:
      "同一条 follower 轨、同一媒体源的相邻两步之间，只要输运层改写了 follower 的 currentTime（正式 seek、拖动预览、落位或恢复对表），该步结束后的快照 group.followerSettling 必为真；守卫只由 follower 的 seeked（未卡顿）或恢复的 playing 帧释放。",
    consequence:
      "没有守卫时，一个慢（未缓冲）seek 完成后的第一帧 playing 会立刻再次对齐、又发起 seek —— 被动对表把自己重新武装成周期性的对齐循环。",
    check(trace) {
      let applicable = 0
      trace.steps.forEach((step, index) => {
        const previous = index > 0 ? trace.steps[index - 1] : undefined
        if (!previous) return
        const follower = previous.after.group.follower
        if (follower === null || step.after.group.follower !== follower) return
        const before = previous.adapters[follower]
        const after = step.adapters[follower]
        // 换源步骤里元素位置归零是装载语义，不是输运层的寻址命令。
        if (before.src === null || before.src !== after.src) return
        if (after.currentTime === before.currentTime) return
        applicable += 1
        if (!step.after.group.followerSettling) {
          fail(
            this,
            index,
            step,
            `follower 位置被改写（${before.currentTime} -> ${after.currentTime}）却没有置 settling`,
          )
        }
      })
      return applicable
    },
  },
  {
    id: "variant-switch-freeze",
    title: "切换中状态冻结，提交才换 variant",
    statement:
      "pendingVariant 非 null 期间 status 保持切换前的稳定值（唯一例外：从 error 重试时变为 loading，因为 error 已被清空）；pending 可被新的 selectVariant 换目标；清除只有三种方式：提交（发一条 variantchange，variant 变为目标）、目标报错（清除 pending、variant 保持旧值、error 非 null）、或 load/reload；不会静默清除。",
    consequence:
      "切换中状态若抖动，UI 会在 loading/playing 之间闪；静默清除 pending 会让界面永远等一个不会来的 variantchange。",
    check(trace) {
      let applicable = 0
      trace.steps.forEach((step, index) => {
        const was = step.before.pendingVariant
        if (was !== null) {
          applicable += 1
          if (step.after.pendingVariant === was) {
            const retryFromError =
              step.before.status === "error" && step.after.status === "loading"
            if (step.after.status !== step.before.status && !retryFromError) {
              fail(
                this,
                index,
                step,
                `pending=${was} 期间 status 从 ${step.before.status} 变为 ${step.after.status}`,
              )
            }
            return
          }
          if (step.after.pendingVariant !== null) {
            // 切换中再次选择另一个可用变体 = 换目标（新的切换，冻结值随之重算）。
            // 这里只管"pending 如何被清除"，不把重定向判成静默清除。
            if (commandOf(step) !== "selectVariant") {
              fail(
                this,
                index,
                step,
                `pending 从 ${was} 变成 ${step.after.pendingVariant}，但不是 selectVariant`,
              )
            }
            return
          }
          const command = commandOf(step)
          if (
            command === "loadSame" ||
            command === "loadRefreshed" ||
            command === "loadOther" ||
            command === "reload"
          ) {
            return
          }
          const commits = eventsOf(step, "variantchange")
          if (commits.length > 0) {
            if (step.after.variant !== was) {
              fail(
                this,
                index,
                step,
                `提交后 variant=${step.after.variant}，目标=${was}`,
              )
            }
            return
          }
          if (
            step.after.error !== null &&
            step.after.variant === step.before.variant
          ) {
            // 目标轨报错：回到旧变体，等待应用显式回退。
            return
          }
          fail(this, index, step, `pending=${was} 被静默清除`)
        }
      })
      return applicable
    },
  },
  {
    id: "heartbeat-on-demand",
    title: "补拍心跳恰好一条且读数单调",
    statement:
      "flushHeartbeat 在已装载变体时恰好产生一条 heartbeat（未装载时零条）；轨迹内所有 heartbeat/sourcechange 的 playedMs 非负且不递减；带 duration 的 heartbeat 满足 0 <= position <= duration。",
    consequence:
      "多拍或少拍会让播放时长重复计算或漏结算；读数倒退会让应用侧算出负增量。",
    check(trace) {
      let applicable = 0
      let lastPlayedMs = -Infinity
      trace.steps.forEach((step, index) => {
        for (const event of step.events) {
          if (event.type === "heartbeat") {
            applicable += 1
            if (!finite(event.playedMs) || event.playedMs < 0) {
              fail(this, index, step, `playedMs=${event.playedMs}`)
            }
            if (event.playedMs < lastPlayedMs) {
              fail(
                this,
                index,
                step,
                `playedMs 倒退：${lastPlayedMs} -> ${event.playedMs}`,
              )
            }
            lastPlayedMs = event.playedMs
            if (event.duration !== null) {
              if (!finite(event.position) || !finite(event.duration)) {
                fail(
                  this,
                  index,
                  step,
                  `heartbeat 含非有限值 position=${event.position} duration=${event.duration}`,
                )
              }
              if (event.position < 0 || event.position > event.duration) {
                fail(
                  this,
                  index,
                  step,
                  `heartbeat position=${event.position} 越界 duration=${event.duration}`,
                )
              }
            }
          }
          if (event.type === "sourcechange") {
            if (event.playedMs < lastPlayedMs) {
              fail(
                this,
                index,
                step,
                `sourcechange.playedMs 倒退：${lastPlayedMs} -> ${event.playedMs}`,
              )
            }
            lastPlayedMs = event.playedMs
          }
        }

        if (commandOf(step) === "flushHeartbeat") {
          applicable += 1
          const beats = eventsOf(step, "heartbeat")
          const expected = step.before.variant === null ? 0 : 1
          if (beats.length !== expected) {
            fail(
              this,
              index,
              step,
              `flushHeartbeat 应产生 ${expected} 条，实际 ${beats.length}`,
            )
          }
        }
      })
      return applicable
    },
  },
  {
    id: "media-config-bounds",
    title: "音量 / 速率 / 静音在边界内且两端一致",
    statement:
      "snapshot.volume ∈ [0,1]、playbackRate ∈ [0.25,4]，volumeLevel 由 (volume, muted) 唯一决定；所有适配器的 volume 与快照一致，master/follower 的 playbackRate 与快照一致；follower 恒为静音，master 的 muted 与快照一致。",
    consequence:
      "越界值会被浏览器拒绝或静默回退；两端速率不一致会让画面持续掉队，静音策略失效会让完整版出现双重声音。",
    check(trace) {
      let applicable = 0
      trace.steps.forEach((step, index) => {
        if (step.after.itemId === null) return
        applicable += 1
        const { volume, muted, playbackRate, volumeLevel, group } = step.after
        if (!finite(volume) || volume < 0 || volume > 1) {
          fail(this, index, step, `volume=${volume} 越界`)
        }
        if (!finite(playbackRate) || playbackRate < 0.25 || playbackRate > 4) {
          fail(this, index, step, `playbackRate=${playbackRate} 越界`)
        }
        if (volumeLevel !== volumeLevelOf(volume, muted)) {
          fail(
            this,
            index,
            step,
            `volumeLevel=${volumeLevel}，但 (volume=${volume}, muted=${muted}) 推出 ${volumeLevelOf(volume, muted)}`,
          )
        }
        for (const role of ["visual", "audio"] as MediaKind[]) {
          const adapter = step.adapters[role]
          if (adapter.volume !== volume) {
            fail(
              this,
              index,
              step,
              `${role} 适配器 volume=${adapter.volume}，快照=${volume}`,
            )
          }
          // 非激活轨会被释放（src=null），速率要等它重新挂上轨才同步；
          // 只对当前担任 master/follower 的轨要求速率一致。
          if (
            (role === group.master || role === group.follower) &&
            adapter.playbackRate !== playbackRate
          ) {
            fail(
              this,
              index,
              step,
              `${role} 适配器 rate=${adapter.playbackRate}，快照=${playbackRate}`,
            )
          }
        }
        if (group.master) {
          if (step.adapters[group.master].muted !== muted) {
            fail(
              this,
              index,
              step,
              `master(${group.master}) muted=${step.adapters[group.master].muted}，快照=${muted}`,
            )
          }
        }
        if (group.follower && !step.adapters[group.follower].muted) {
          fail(this, index, step, `follower(${group.follower}) 未静音`)
        }
      })
      return applicable
    },
  },
]

export function checkTrace(trace: Trace): Record<string, number> {
  const coverage: Record<string, number> = {}
  for (const invariant of INVARIANTS) {
    coverage[invariant.id] = invariant.check(trace)
  }
  return coverage
}
