import { useState } from "react"
import { createPlayer } from "../core/player"
import {
  createDomFullscreenPort,
  createDomPictureInPicturePort,
} from "../media/dom-ports"
import type { Player, PlayerOptions } from "../types"

/**
 * 创建一个 player 实例并（默认）补齐 DOM 能力端口。
 *
 * 生命周期归调用方：本 hook **不**在卸载时 `destroy()` —— 播放器通常是应用级
 * 长生命周期单例（web 现状即模块级 zustand store），自动销毁会在 React 严格
 * 模式的"挂载→清理→再挂载"里把实例销毁掉。需要销毁时由调用方显式 `player.destroy()`。
 *
 * `options` 只在首次渲染被读取（后续变化不重建实例）；实例被丢弃时不会留下
 * 心跳定时器（心跳在首次 `load` 才启动）。
 */
export function useCreatePlayer(options: PlayerOptions = {}): Player {
  const [player] = useState<Player>(() =>
    createPlayer({
      ...options,
      fullscreen: options.fullscreen ?? createDomFullscreenPort(),
      pictureInPicture:
        options.pictureInPicture ?? createDomPictureInPicturePort(),
    }),
  )
  return player
}
