/**
 * `dual-track-player/react`：React 绑定入口。
 *
 * 包内不提供任何 UI 组件（kernel.md §1/§6）：这里只有数据订阅、命令派发与 ref 注入点，
 * 界面由应用按自己的设计系统实现。
 */
export {
  PlayerProvider,
  usePlayer,
  usePlayerDispatch,
  usePlayerEvents,
  usePlayerSelector,
} from "./player-context"
export type { PlayerProviderProps } from "./player-context"
export { MediaSlot, useFullscreenRef } from "./media-slot"
export type { MediaSlotProps } from "./media-slot"
export { useCreatePlayer } from "./use-create-player"
export { createDomAdapter } from "../media/dom-adapter"
export {
  createDomFullscreenPort,
  createDomPictureInPicturePort,
} from "../media/dom-ports"
