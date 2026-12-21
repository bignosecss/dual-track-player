/**
 * `dual-track-player/testing`：测试工具入口（不参与生产 bundle）。
 */
export {
  createFakeAdapter,
  FakeMediaAdapter,
  flushMediaEvents,
} from "./fake-adapter"
export type { FakeMediaAdapterOptions } from "./fake-adapter"
