import { createElement, useCallback, useRef, type CSSProperties } from "react"
import type { MediaAdapter } from "../types"
import { createDomAdapter } from "../media/dom-adapter"
import type { MediaKind } from "../types"
import { usePlayer } from "./player-context"

export interface MediaSlotProps {
  kind: MediaKind
  className?: string
  style?: CSSProperties
}

/**
 * 裸媒体元素绑定（kernel.md §6 A2）。
 *
 * 元素标签由本组件创建，但**零样式、零布局、零结构意见**：位置、数量（条件渲染）、
 * `className`、全屏容器、portal、容器响应式全部由应用决定。包内刻意不使用 JSX
 * （用 `createElement`），避免消费方 bundler 的 JSX 配置差异。
 *
 * 注意（kernel.md §6 R2）：**不要**在这个元素上传 `src`/`muted`/`loop`/`preload`/
 * `playbackRate` 等媒体属性 —— 那些由内核按 `PlayerOptions.media` 统一设定，
 * 否则 React 重渲染会覆写内核的决定。
 */
export function MediaSlot({ kind, className, style }: MediaSlotProps) {
  const player = usePlayer()
  const adapterRef = useRef<MediaAdapter | null>(null)

  const attachRef = useCallback(
    (element: HTMLMediaElement | null) => {
      if (element) {
        const adapter = createDomAdapter(element, player.getMediaConfig())
        adapterRef.current = adapter
        player.attach(kind, adapter)
        return
      }
      // 带身份卸载：退出动画期间新旧两棵树共存时，旧树的 ref 置空不得夺走新树的元素。
      const adapter = adapterRef.current
      adapterRef.current = null
      if (adapter) player.detach(kind, adapter)
    },
    [player, kind],
  )

  // 包内刻意不用 JSX（避免消费方 bundler 的 JSX 配置差异），只能走 createElement。
  // 下面的 `ref` 是交给 React 的（commit 期才读 callback ref），并非 render 期读
  // ref.current —— react-hooks/refs 在此是误报。
  // eslint-disable-next-line react-hooks/refs -- 见上
  return createElement(kind === "audio" ? "audio" : "video", {
    ref: attachRef,
    className,
    style,
  })
}

/**
 * 全屏目标容器的 ref 注入点（kernel.md §6 R3）：把它交给**应用自己的**容器元素
 * （通常是包住媒体元素与所有 overlay 的那层），内核只负责在全屏时使用它。
 */
export function useFullscreenRef(): (element: HTMLElement | null) => void {
  const player = usePlayer()
  const elementRef = useRef<HTMLElement | null>(null)
  return useCallback(
    (element: HTMLElement | null) => {
      if (element) {
        elementRef.current = element
        player.setFullscreenElement(element)
        return
      }
      // 带身份清空：退出动画期间新旧两棵树共存时，旧树不得清掉新树的目标。
      const previous = elementRef.current
      elementRef.current = null
      if (previous) player.setFullscreenElement(null, previous)
    },
    [player],
  )
}
