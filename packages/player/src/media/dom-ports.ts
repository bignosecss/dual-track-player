import type { FullscreenPort, PictureInPicturePort } from "../types"

/**
 * 原生 DOM 能力端口（kernel.md §4/§10）。
 *
 * core 不碰 DOM：全屏/PiP 的"请求 + 可用性 + 活动状态"都通过端口注入，
 * 测试用假端口替换即可。React 层（`dual-track-player/react`）默认装配这两个实现。
 */

function hasDocument(): boolean {
  return typeof document !== "undefined"
}

export function createDomFullscreenPort(): FullscreenPort {
  return {
    get available() {
      // 只看 `fullscreenEnabled` 不够：老 iOS 上它可能不存在（`undefined !== false`
      // 会被误判成可用），真正调用时 `requestFullscreen` 是 undefined。入口要的是
      // “能不能真的请求”，两个条件都成立才算可用。
      return (
        hasDocument() &&
        document.fullscreenEnabled !== false &&
        typeof document.documentElement?.requestFullscreen === "function"
      )
    },
    async request(element: Element) {
      await element.requestFullscreen()
    },
    async exit() {
      if (!hasDocument() || !document.fullscreenElement) return
      await document.exitFullscreen()
    },
    isActive() {
      return hasDocument() && !!document.fullscreenElement
    },
    onChange(listener) {
      if (!hasDocument()) return () => {}
      const handler = () => listener(!!document.fullscreenElement)
      document.addEventListener("fullscreenchange", handler)
      return () => document.removeEventListener("fullscreenchange", handler)
    },
  }
}

export function createDomPictureInPicturePort(): PictureInPicturePort {
  return {
    get available() {
      return (
        hasDocument() &&
        document.pictureInPictureEnabled === true &&
        typeof HTMLVideoElement !== "undefined" &&
        typeof HTMLVideoElement.prototype.requestPictureInPicture === "function"
      )
    },
    async request(element: Element) {
      const video = element as HTMLVideoElement
      if (typeof video.requestPictureInPicture !== "function") return
      await video.requestPictureInPicture()
    },
    async exit() {
      if (!hasDocument() || !document.pictureInPictureElement) return
      await document.exitPictureInPicture()
    },
    isActive() {
      return hasDocument() && !!document.pictureInPictureElement
    },
    onChange(listener) {
      if (!hasDocument()) return () => {}
      const handler = () => listener(!!document.pictureInPictureElement)
      document.addEventListener("enterpictureinpicture", handler)
      document.addEventListener("leavepictureinpicture", handler)
      return () => {
        document.removeEventListener("enterpictureinpicture", handler)
        document.removeEventListener("leavepictureinpicture", handler)
      }
    },
  }
}
