import type { MediaAdapter, MediaConfig } from "../types"

/**
 * 原生 `<video>/<audio>` 的 `MediaAdapter` 实现（kernel.md §6）。
 *
 * 属性策略**全部由 core 设定**（kernel.md §6 R2）：运行时状态（src/preload/loop/muted/
 * volume/playbackRate/currentTime）走下面的 getter/setter；元素创建期的静态属性
 * （playsInline / disablePictureInPicture / crossOrigin）在创建 adapter 时一次性施加。
 * 应用的 JSX 只负责元素的存在与布局，不应传这些属性，否则 React 重渲染会覆写 core 的决定。
 */
type StaticMediaAttributes = Pick<
  MediaConfig,
  "playsInline" | "disablePictureInPicture" | "crossOrigin"
>

function readRanges(
  ranges: TimeRanges | undefined,
): Array<readonly [number, number]> {
  if (!ranges) return []
  const out: Array<readonly [number, number]> = []
  for (let i = 0; i < ranges.length; i += 1) {
    out.push([ranges.start(i), ranges.end(i)] as const)
  }
  return out
}

export function createDomAdapter(
  element: HTMLMediaElement,
  attributes: StaticMediaAttributes = {},
): MediaAdapter {
  // playsInline / disablePictureInPicture 声明在 HTMLVideoElement 上。
  const video = element as HTMLVideoElement
  if (attributes.playsInline) {
    // iOS 必须显式声明，否则全屏播放行为与自动播放策略都会异常。
    video.playsInline = true
  }
  if (attributes.disablePictureInPicture) {
    video.disablePictureInPicture = true
  }
  if (attributes.crossOrigin !== undefined) {
    element.crossOrigin = attributes.crossOrigin
  }

  return {
    get element() {
      return element
    },
    get displaySize() {
      const video = element as HTMLVideoElement
      return { width: video.videoWidth ?? 0, height: video.videoHeight ?? 0 }
    },
    get src() {
      return element.getAttribute("src")
    },
    set src(value) {
      if (value === null) {
        // 释放资源：移除属性并 load()，等价于"卸载"（kernel.md §6 R1）。
        element.removeAttribute("src")
        element.load()
        return
      }
      if (element.getAttribute("src") === value) return
      element.setAttribute("src", value)
    },
    get preload() {
      return element.preload
    },
    set preload(value) {
      element.preload = value as HTMLMediaElement["preload"]
    },
    get loop() {
      return element.loop
    },
    set loop(value) {
      element.loop = value
    },
    get muted() {
      return element.muted
    },
    set muted(value) {
      element.muted = value
    },
    get volume() {
      return element.volume
    },
    set volume(value) {
      element.volume = value
    },
    get playbackRate() {
      return element.playbackRate
    },
    set playbackRate(value) {
      element.playbackRate = value
    },
    get currentTime() {
      return element.currentTime
    },
    set currentTime(value) {
      element.currentTime = value
    },
    get paused() {
      return element.paused
    },
    get seeking() {
      return element.seeking
    },
    get duration() {
      return element.duration
    },
    get readyState() {
      return element.readyState
    },
    get buffered() {
      return readRanges(element.buffered)
    },
    get seekable() {
      return readRanges(element.seekable)
    },
    get error() {
      const err = element.error
      if (!err) return null
      return { code: err.code, message: err.message }
    },
    play() {
      const result = element.play()
      // 老浏览器可能返回 undefined；统一成 Promise，避免调用方分支。
      return result ?? Promise.resolve()
    },
    pause() {
      element.pause()
    },
    fastSeek(time) {
      // `fastSeek()` 只有 Safari / Firefox 有；Chrome / Edge 回退到精确赋值。
      const media = element as HTMLMediaElement & {
        fastSeek?: (time: number) => void
      }
      if (typeof media.fastSeek === "function") media.fastSeek(time)
      else element.currentTime = time
    },
    load() {
      element.load()
    },
    on(type, handler) {
      element.addEventListener(type, handler)
      return () => element.removeEventListener(type, handler)
    },
  }
}
