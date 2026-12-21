import { describe, expect, it } from "vitest"
import { createDemoItem, joinMediaUrl } from "./demo-item"

describe("demo item", () => {
  it("joins media paths against the deployment base", () => {
    expect(joinMediaUrl("/dual-track-player/", "media/edited.mp4")).toBe(
      "/dual-track-player/media/edited.mp4",
    )
    expect(joinMediaUrl("/dual-track-player", "/media/edited.mp4")).toBe(
      "/dual-track-player/media/edited.mp4",
    )
    expect(joinMediaUrl("/", "media/complete-audio.m4a")).toBe(
      "/media/complete-audio.m4a",
    )
  })

  it("declares complete as audio-master plus looping visual follower", () => {
    const item = createDemoItem("/dual-track-player/")
    const complete = item.variants.find((variant) => variant.id === "complete")
    expect(item.defaultVariant).toBe("complete")
    expect(complete?.available).toBe(true)
    expect(complete?.tracks).toEqual([
      {
        kind: "audio",
        src: "/dual-track-player/media/complete-audio.m4a",
        preload: "auto",
      },
      {
        kind: "visual",
        src: "/dual-track-player/media/visual-loop.mp4",
        loop: true,
        preload: "auto",
      },
    ])
  })

  it("declares edited as a single visual master", () => {
    const item = createDemoItem("/dual-track-player/")
    const edited = item.variants.find((variant) => variant.id === "edited")
    expect(edited?.label).toBe("剪辑版")
    expect(edited?.tracks).toEqual([
      {
        kind: "visual",
        src: "/dual-track-player/media/edited.mp4",
        preload: "auto",
      },
    ])
  })
})
