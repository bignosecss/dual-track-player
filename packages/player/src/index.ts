/**
 * `dual-track-player` 主入口：业务无关的 headless 播放器内核。
 *
 * 本包不含任何 UI/样式/文案/i18n，也不含任何业务字段：
 * 业务侧负责把接口响应映射成 `PlayerItem`，并把 UI 建在 `PlayerSnapshot` 之上。
 * React 绑定见 `dual-track-player/react`，测试工具见 `dual-track-player/testing`。
 */
export { createPlayer } from "./core/player"
export { createDomAdapter } from "./media/dom-adapter"
export {
  createDomFullscreenPort,
  createDomPictureInPicturePort,
} from "./media/dom-ports"
export {
  attachResumePolicy,
  createMemoryResumeStorage,
} from "./policies/resume"
export type {
  ResumeHandle,
  ResumePolicyOptions,
  ResumeStorage,
} from "./policies/resume"
export { attachTelemetryPolicy } from "./policies/telemetry"
export type {
  PlayerSessionStats,
  TelemetryHandle,
  TelemetryPolicyOptions,
} from "./policies/telemetry"
export type {
  FullscreenPort,
  MediaAdapter,
  MediaConfig,
  MediaErrorLike,
  MediaEventType,
  MediaKind,
  MediaTrack,
  PictureInPicturePort,
  Player,
  PlayerCommand,
  PlayerCue,
  PlayerError,
  PlayerErrorCode,
  PlayerEvent,
  PlayerEventRecord,
  PlayerGroupHealth,
  PlayerItem,
  PlayerOptions,
  PlayerSnapshot,
  PlayerStatus,
  PlayerTextTrackInfo,
  PlayerVariant,
  PlayerVariantInfo,
  VariantPositionPolicy,
  VolumeLevel,
} from "./types"
