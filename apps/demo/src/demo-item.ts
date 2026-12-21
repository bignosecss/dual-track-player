import type { PlayerItem } from "dual-track-player"

export const COMPLETE_VARIANT_ID = "complete"
export const EDITED_VARIANT_ID = "edited"

export function joinMediaUrl(base: string, path: string): string {
  const normalizedBase = base.endsWith("/") ? base : `${base}/`
  return `${normalizedBase}${path.replace(/^\/+/, "")}`
}

export function mediaUrl(path: string): string {
  return joinMediaUrl(import.meta.env.BASE_URL, path)
}

export function createDemoItem(base: string = import.meta.env.BASE_URL): PlayerItem {
  return {
    id: "dual-track-playback-demo",
    title: "双轨播放演示",
    defaultVariant: COMPLETE_VARIANT_ID,
    variants: [
      {
        id: COMPLETE_VARIANT_ID,
        label: "完整版",
        available: true,
        aspectRatio: 16 / 9,
        tracks: [
          {
            kind: "audio",
            src: joinMediaUrl(base, "media/complete-audio.m4a"),
            preload: "auto",
          },
          {
            kind: "visual",
            src: joinMediaUrl(base, "media/visual-loop.mp4"),
            loop: true,
            preload: "auto",
          },
        ],
      },
      {
        id: EDITED_VARIANT_ID,
        label: "剪辑版",
        available: true,
        aspectRatio: 16 / 9,
        tracks: [
          {
            kind: "visual",
            src: joinMediaUrl(base, "media/edited.mp4"),
            preload: "auto",
          },
        ],
      },
    ],
  }
}

export const DEMO_ITEM = createDemoItem()
