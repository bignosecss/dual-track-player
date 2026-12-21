import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import type {
  Player,
  PlayerCommand,
  PlayerEventRecord,
  PlayerSnapshot,
} from "../types"

/**
 * React 绑定（kernel.md §6 A2）：包只提供**数据与 ref 注入点**，
 * 布局、控件、样式、文案全部由应用实现。
 */
const PlayerContext = createContext<Player | null>(null)

export interface PlayerProviderProps {
  player: Player
  children?: ReactNode
}

export function PlayerProvider({ player, children }: PlayerProviderProps) {
  return createElement(PlayerContext.Provider, { value: player }, children)
}

export function usePlayer(): Player {
  const player = useContext(PlayerContext)
  if (!player) {
    throw new Error("usePlayer 必须在 <PlayerProvider> 内使用")
  }
  return player
}

/**
 * 订阅快照的**切片**。
 *
 * 缓存按「快照身份 + selector 身份」双键：快照没变但 selector 换了（例如它依赖的
 * props 变了）时也必须重算 —— 只按快照缓存会把旧选择结果一直返回。
 *
 * **selector 需要稳定引用**（模块级函数或 `useCallback`）：内联 selector 每次渲染
 * 都是新身份，返回对象时会触发一次额外重算；返回原始值的场景可以内联。
 */
export function usePlayerSelector<T>(
  selector: (snapshot: PlayerSnapshot) => T,
): T {
  const player = usePlayer()
  const cache = useRef<{
    snapshot: PlayerSnapshot
    selector: (snapshot: PlayerSnapshot) => T
    value: T
  } | null>(null)

  const getSelection = useCallback(() => {
    const snapshot = player.getSnapshot()
    const cached = cache.current
    if (
      cached &&
      cached.snapshot === snapshot &&
      cached.selector === selector
    ) {
      return cached.value
    }
    const value = selector(snapshot)
    cache.current = { snapshot, selector, value }
    return value
  }, [player, selector])

  return useSyncExternalStore(player.subscribe, getSelection, getSelection)
}

export function usePlayerDispatch(): (command: PlayerCommand) => void {
  const player = usePlayer()
  return useCallback(
    (command: PlayerCommand) => {
      player.dispatch(command)
    },
    [player],
  )
}

/** 订阅事件流（埋点/监控用）。listener 身份可变，始终调用最新一次传入的。 */
export function usePlayerEvents(
  listener: (record: PlayerEventRecord) => void,
): void {
  const player = usePlayer()
  const listenerRef = useRef(listener)
  useEffect(() => {
    listenerRef.current = listener
  })
  useEffect(
    () => player.subscribeEvents((record) => listenerRef.current(record)),
    [player],
  )
}
