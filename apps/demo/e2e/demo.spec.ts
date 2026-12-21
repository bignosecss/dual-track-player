import { expect, test, type Page } from "@playwright/test"

// Deliberate observation windows (not synchronization): a seek storm or a spurious
// resume would show up as events or motion during these bounded stretches. All
// synchronization uses expect.poll / locator assertions instead.
const SEEK_STORM_WINDOW_MS = 2500
const FROZEN_SAMPLE_MS = 250
const SEEK_COUNT_WINDOW_MS = 1200
const RECOVERY_GRACE_MS = 250

interface TrackSnapshot {
  src: string
  paused: boolean
  currentTime: number
  duration: number | null
  muted: boolean
  loop: boolean
  readyState: number
}

interface TracksSnapshot {
  audio: TrackSnapshot | null
  video: TrackSnapshot | null
}

interface SeekCounts {
  audio: number
  video: number
}

type SeekWindow = Window & {
  __seekCounts?: SeekCounts
  __seekListenersInstalled?: boolean
}

function trackErrors(page: Page): string[] {
  const errors: string[] = []
  page.on("pageerror", (error) => {
    errors.push(`pageerror: ${error.message}`)
  })
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(`console.error: ${message.text()}`)
    }
  })
  page.on("requestfailed", (request) => {
    errors.push(
      `requestfailed: ${request.method()} ${request.url()} (${request.failure()?.errorText ?? "unknown"})`,
    )
  })
  page.on("response", (response) => {
    if (response.status() >= 400) {
      errors.push(`http ${response.status()}: ${response.url()}`)
    }
  })
  return errors
}

async function metricValue(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).getAttribute("data-value")) ?? ""
}

async function signedMetric(page: Page, testId: string): Promise<number> {
  return Number(await metricValue(page, testId))
}

async function readTracks(page: Page): Promise<TracksSnapshot> {
  return page.evaluate(() => {
    const read = (selector: "audio" | "video") => {
      const element = document.querySelector<HTMLMediaElement>(selector)
      if (!element) return null
      return {
        src: element.src,
        paused: element.paused,
        currentTime: element.currentTime,
        duration: Number.isFinite(element.duration) ? element.duration : null,
        muted: element.muted,
        loop: element.loop,
        readyState: element.readyState,
      }
    }
    return { audio: read("audio"), video: read("video") }
  })
}

async function resetSeekCounts(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window as SeekWindow
    state.__seekCounts = { audio: 0, video: 0 }
    if (state.__seekListenersInstalled) return
    state.__seekListenersInstalled = true
    for (const element of document.querySelectorAll<HTMLMediaElement>("audio, video")) {
      element.addEventListener("seeking", () => {
        const counts = (window as SeekWindow).__seekCounts
        if (!counts) return
        if (element.tagName === "AUDIO") counts.audio += 1
        else counts.video += 1
      })
    }
  })
}

async function readSeekCounts(page: Page): Promise<SeekCounts> {
  return page.evaluate(() => (window as SeekWindow).__seekCounts ?? { audio: 0, video: 0 })
}

async function openDemo(page: Page): Promise<void> {
  await page.goto("/dual-track-player/", { waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "ready")
  await expect(page.getByTestId("metric-variant")).toHaveAttribute("data-value", "complete")
  await expect(page.getByTestId("metric-master")).toHaveAttribute("data-value", "audio")
  await expect(page.getByTestId("metric-follower")).toHaveAttribute("data-value", "visual")
  await expect
    .poll(async () => Number(await metricValue(page, "metric-duration")))
    .toBeGreaterThan(59.8)
}

async function startCompletePlayback(page: Page): Promise<void> {
  await page.getByTestId("btn-play-toggle").click()
  await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
  await expect
    .poll(async () => (await readTracks(page)).audio?.currentTime ?? 0)
    .toBeGreaterThan(0.4)
  await expect
    .poll(async () => (await readTracks(page)).video?.currentTime ?? 0)
    .toBeGreaterThan(0.4)
}

async function waitForSettledDrift(page: Page): Promise<void> {
  await expect
    .poll(async () => Math.abs(await signedMetric(page, "metric-drift")))
    .toBeLessThanOrEqual(0.2)
  await expect(page.getByTestId("metric-follower-settling")).toHaveAttribute(
    "data-value",
    "false",
  )
}

test.describe("dual-track-player demo", () => {
  test("完整版起播：音频主时钟驱动循环视觉轨，无 seek 风暴", async ({ page }) => {
    const errors = trackErrors(page)
    await openDemo(page)
    await resetSeekCounts(page)
    await startCompletePlayback(page)
    await page.waitForTimeout(SEEK_STORM_WINDOW_MS)

    const tracks = await readTracks(page)
    expect(tracks.audio).not.toBeNull()
    expect(tracks.video).not.toBeNull()
    const audio = tracks.audio as TrackSnapshot
    const video = tracks.video as TrackSnapshot

    expect(audio.paused).toBe(false)
    expect(video.paused).toBe(false)
    expect(audio.muted).toBe(false)
    expect(video.muted).toBe(true)
    expect(video.loop).toBe(true)
    await expect
      .poll(async () => (await readTracks(page)).audio?.currentTime ?? 0, { timeout: 5000 })
      .toBeGreaterThan(2)
    await expect
      .poll(async () => (await readTracks(page)).video?.currentTime ?? 0, { timeout: 5000 })
      .toBeGreaterThan(0)
    await expect
      .poll(
        async () => {
          const now = await readTracks(page)
          return Math.abs(
            (now.video?.currentTime ?? 0) - ((now.audio?.currentTime ?? 0) % 8),
          )
        },
        { timeout: 5000 },
      )
      .toBeLessThanOrEqual(0.3)
    await expect
      .poll(async () => Math.abs(await signedMetric(page, "metric-drift")), { timeout: 5000 })
      .toBeLessThanOrEqual(0.2)
    await expect(page.getByTestId("metric-master")).toHaveAttribute("data-value", "audio")
    await expect(page.getByTestId("metric-follower")).toHaveAttribute("data-value", "visual")
    await expect(page.getByTestId("metric-follower-settling")).toHaveAttribute(
      "data-value",
      "false",
    )
    await expect(page.getByTestId("metric-follower-buffering")).toHaveAttribute(
      "data-value",
      "false",
    )
    await expect(page.getByTestId("metric-buffering")).toHaveAttribute("data-value", "false")

    const counts = await readSeekCounts(page)
    expect(counts.video).toBeLessThanOrEqual(2)
    await expect(
      page.locator('[data-testid="event-row"][data-event-type="playing"][data-role="master"]').first(),
    ).toBeVisible()
    expect(errors).toEqual([])
  })

  test("播完后 seek + play 重启两轨，ended 后直接播放从头开始", async ({ page }) => {
    const errors = trackErrors(page)
    await openDemo(page)
    await startCompletePlayback(page)
    const duration = Number(await metricValue(page, "metric-duration"))
    expect(duration).toBeGreaterThan(59.8)
    const slider = page.getByTestId("seek-slider")

    await slider.fill(String(duration - 0.5))
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "ended")
    await expect
      .poll(async () => {
        const tracks = await readTracks(page)
        return tracks.audio?.paused === true && tracks.video?.paused === true
      })
      .toBe(true)
    const endedFirst = await readTracks(page)
    await page.waitForTimeout(FROZEN_SAMPLE_MS)
    const endedSecond = await readTracks(page)
    expect(
      Math.abs((endedSecond.audio?.currentTime ?? 0) - (endedFirst.audio?.currentTime ?? 0)),
    ).toBeLessThanOrEqual(0.05)
    expect(
      Math.abs((endedSecond.video?.currentTime ?? 0) - (endedFirst.video?.currentTime ?? 0)),
    ).toBeLessThanOrEqual(0.05)

    await slider.fill("10")
    await expect
      .poll(async () => Number(await metricValue(page, "metric-position")))
      .toBeGreaterThan(9.8)
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "paused")
    await resetSeekCounts(page)
    await page.getByTestId("btn-play-toggle").click()
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    await expect
      .poll(async () => (await readTracks(page)).audio?.currentTime ?? 0)
      .toBeGreaterThan(10.3)
    const resumed = await readTracks(page)
    expect(resumed.audio?.paused).toBe(false)
    expect(resumed.video?.paused).toBe(false)
    expect(resumed.audio?.currentTime ?? 0).toBeGreaterThan(10)
    expect(resumed.audio?.currentTime ?? 0).toBeLessThan(11.5)
    expect(resumed.video?.currentTime ?? 0).toBeGreaterThan(1.6)
    expect(resumed.video?.currentTime ?? 0).toBeLessThan(4)
    const expectedLoop = (resumed.audio?.currentTime ?? 0) % 8
    expect(
      Math.abs((resumed.video?.currentTime ?? 0) - expectedLoop),
    ).toBeLessThanOrEqual(0.4)
    await page.waitForTimeout(SEEK_COUNT_WINDOW_MS)
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    expect((await readSeekCounts(page)).video).toBeLessThanOrEqual(2)

    await slider.fill(String(duration - 0.4))
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "ended")
    await resetSeekCounts(page)
    await page.getByTestId("btn-play-toggle").click()
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    await expect
      .poll(async () => {
        const tracks = await readTracks(page)
        return (tracks.audio?.currentTime ?? 0) > 0.4 && (tracks.video?.currentTime ?? 0) > 0.4
      })
      .toBe(true)
    const restarted = await readTracks(page)
    expect(restarted.audio?.currentTime ?? 0).toBeLessThan(5)
    expect(restarted.video?.currentTime ?? 0).toBeLessThan(5)
    const restartExpected = (restarted.audio?.currentTime ?? 0) % 8
    expect(
      Math.abs((restarted.video?.currentTime ?? 0) - restartExpected),
    ).toBeLessThanOrEqual(0.4)
    expect((await readSeekCounts(page)).video).toBeLessThanOrEqual(2)
    expect(errors).toEqual([])
  })

  test("让画面卡一下：followerBuffering + drift 增大，恢复后对表且无 seek 风暴", async ({
    page,
  }) => {
    const errors = trackErrors(page)
    await openDemo(page)
    await startCompletePlayback(page)
    await waitForSettledDrift(page)
    await resetSeekCounts(page)

    await page.getByTestId("btn-stall-visual").click()
    await expect(page.getByTestId("btn-stall-visual")).toBeDisabled()
    await expect(page.getByTestId("btn-stall-visual")).toHaveAttribute("aria-busy", "true")
    await expect(page.getByText("正在模拟画面卡顿")).toBeVisible()
    await expect(page.getByTestId("metric-follower-buffering")).toHaveAttribute(
      "data-value",
      "true",
    )
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")

    const frozenFirst = await readTracks(page)
    await expect
      .poll(async () => (await readTracks(page)).audio?.currentTime ?? 0, { timeout: 2000 })
      .toBeGreaterThan((frozenFirst.audio?.currentTime ?? 0) + 0.25)
    const frozenSecond = await readTracks(page)
    expect(
      Math.abs((frozenSecond.video?.currentTime ?? 0) - (frozenFirst.video?.currentTime ?? 0)),
    ).toBeLessThanOrEqual(0.05)
    await expect
      .poll(async () => Math.abs(await signedMetric(page, "metric-drift")), { timeout: 2500 })
      .toBeGreaterThanOrEqual(0.5)
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    await expect(page.getByTestId("metric-buffering")).toHaveAttribute("data-value", "false")

    await expect
      .poll(async () => metricValue(page, "metric-follower-buffering"), { timeout: 4000 })
      .toBe("false")
    await expect
      .poll(async () => Math.abs(await signedMetric(page, "metric-drift")), { timeout: 4000 })
      .toBeLessThanOrEqual(0.2)
    await expect(page.getByTestId("btn-stall-visual")).toBeEnabled()
    await expect
      .poll(async () => {
        const tracks = await readTracks(page)
        return (
          tracks.video?.paused === false &&
          (tracks.video?.currentTime ?? 0) > (frozenSecond.video?.currentTime ?? 0) + 0.2
        )
      })
      .toBe(true)
    const counts = await readSeekCounts(page)
    expect(counts.video).toBeGreaterThanOrEqual(1)
    expect(counts.video).toBeLessThanOrEqual(2)
    await expect(
      page.locator('[data-testid="event-row"][data-event-type="waiting"][data-role="follower"]').first(),
    ).toBeVisible()
    await expect(
      page.locator('[data-testid="event-row"][data-event-type="playing"][data-role="follower"]').first(),
    ).toBeVisible()
    expect(errors).toEqual([])
  })

  test("让声音卡一下：buffering 但 status 保持 playing，恢复后两轨对表", async ({
    page,
  }) => {
    const errors = trackErrors(page)
    await openDemo(page)
    await startCompletePlayback(page)
    await waitForSettledDrift(page)
    await resetSeekCounts(page)

    await page.getByTestId("btn-stall-audio").click()
    await expect(page.getByTestId("btn-stall-audio")).toBeDisabled()
    await expect(page.getByTestId("btn-stall-audio")).toHaveAttribute("aria-busy", "true")
    await expect(page.getByText("正在模拟声音卡顿")).toBeVisible()
    await expect(page.getByTestId("metric-buffering")).toHaveAttribute("data-value", "true")
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")

    const frozenFirst = await readTracks(page)
    await expect
      .poll(async () => (await readTracks(page)).video?.currentTime ?? 0, { timeout: 2000 })
      .toBeGreaterThan((frozenFirst.video?.currentTime ?? 0) + 0.25)
    const frozenSecond = await readTracks(page)
    expect(
      Math.abs((frozenSecond.audio?.currentTime ?? 0) - (frozenFirst.audio?.currentTime ?? 0)),
    ).toBeLessThanOrEqual(0.05)
    await expect
      .poll(async () => Math.abs(await signedMetric(page, "metric-drift")), { timeout: 2000 })
      .toBeGreaterThanOrEqual(0.25)
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    await expect(page.getByTestId("metric-buffering")).toHaveAttribute("data-value", "true")

    await expect
      .poll(async () => metricValue(page, "metric-buffering"), { timeout: 4000 })
      .toBe("false")
    await expect
      .poll(async () => Math.abs(await signedMetric(page, "metric-drift")), { timeout: 4000 })
      .toBeLessThanOrEqual(0.2)
    await expect(page.getByTestId("btn-stall-audio")).toBeEnabled()
    await expect
      .poll(async () => {
        const tracks = await readTracks(page)
        return (
          (tracks.audio?.currentTime ?? 0) > (frozenSecond.audio?.currentTime ?? 0) + 0.2 &&
          (tracks.video?.currentTime ?? 0) > (frozenSecond.video?.currentTime ?? 0) + 0.2
        )
      })
      .toBe(true)
    expect((await readSeekCounts(page)).video).toBeLessThanOrEqual(2)
    await expect(
      page.locator('[data-testid="event-row"][data-event-type="waiting"][data-role="master"]').first(),
    ).toBeVisible()
    expect(errors).toEqual([])
  })

  test("变体切换即 master 选举：完整版 ↔ 剪辑版", async ({ page }) => {
    const errors = trackErrors(page)
    await openDemo(page)
    await startCompletePlayback(page)

    await page.getByTestId("btn-variant-edited").click()
    await expect(page.getByTestId("metric-variant")).toHaveAttribute("data-value", "edited")
    await expect(page.getByTestId("metric-master")).toHaveAttribute("data-value", "visual")
    await expect(page.getByTestId("metric-follower")).toHaveAttribute("data-value", "")
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    await expect
      .poll(async () => Number(await metricValue(page, "metric-duration")))
      .toBeGreaterThan(19.8)
    const editedTracks = await readTracks(page)
    expect(editedTracks.video?.src ?? "").toContain("/dual-track-player/media/edited.mp4")
    expect(editedTracks.video?.duration ?? 0).toBeGreaterThan(19.8)
    expect(editedTracks.video?.paused).toBe(false)
    expect(editedTracks.audio?.src ?? "").toBe("")
    expect(editedTracks.audio?.paused).toBe(true)
    const editedTime = editedTracks.video?.currentTime ?? 0
    await expect
      .poll(async () => (await readTracks(page)).video?.currentTime ?? 0)
      .toBeGreaterThan(editedTime + 0.3)
    await expect(
      page.locator('[data-testid="event-row"][data-event-type="variantchange"]').first(),
    ).toContainText("complete → edited")
    await expect(
      page.locator('[data-testid="event-row"][data-event-type="sourcechange"]').first(),
    ).toBeVisible()
    await expect(
      page.locator('[data-testid="event-row"][data-event-type="sourcechange"]', {
        hasText: "variant=complete",
      }),
    ).toHaveCount(1)

    await page.getByTestId("btn-variant-complete").click()
    await expect(page.getByTestId("metric-variant")).toHaveAttribute("data-value", "complete")
    await expect(page.getByTestId("metric-master")).toHaveAttribute("data-value", "audio")
    await expect(page.getByTestId("metric-follower")).toHaveAttribute("data-value", "visual")
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    await expect
      .poll(async () => Number(await metricValue(page, "metric-duration")))
      .toBeGreaterThan(59.8)
    await expect
      .poll(async () => {
        const tracks = await readTracks(page)
        return tracks.audio?.paused === false && tracks.video?.paused === false
      })
      .toBe(true)
    await expect
      .poll(async () => Math.abs(await signedMetric(page, "metric-drift")), { timeout: 4000 })
      .toBeLessThanOrEqual(0.2)
    const restoredTracks = await readTracks(page)
    expect(restoredTracks.audio?.src ?? "").toContain(
      "/dual-track-player/media/complete-audio.m4a",
    )
    expect(restoredTracks.video?.src ?? "").toContain(
      "/dual-track-player/media/visual-loop.mp4",
    )
    const restoredAudioTime = restoredTracks.audio?.currentTime ?? 0
    const restoredVideoTime = restoredTracks.video?.currentTime ?? 0
    await expect
      .poll(async () => {
        const tracks = await readTracks(page)
        return (
          (tracks.audio?.currentTime ?? 0) > restoredAudioTime + 0.2 &&
          (tracks.video?.currentTime ?? 0) > restoredVideoTime + 0.2
        )
      })
      .toBe(true)
    await expect(
      page.locator('[data-testid="event-row"][data-event-type="variantchange"]', {
        hasText: "edited → complete",
      }),
    ).toHaveCount(1)
    await expect(
      page.locator('[data-testid="event-row"][data-event-type="sourcechange"]').first(),
    ).toBeVisible()
    expect(errors).toEqual([])
  })

  test("375px 响应式与键盘可达", async ({ page }) => {
    const errors = trackErrors(page)
    await page.setViewportSize({ width: 375, height: 812 })
    await openDemo(page)

    const initialLayout = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    expect(initialLayout.scrollWidth).toBeLessThanOrEqual(initialLayout.innerWidth + 1)

    for (const button of await page.getByRole("button").all()) {
      await expect(button).toHaveAccessibleName(/\S/)
    }
    const playButton = page.getByTestId("btn-play-toggle")
    await expect(playButton).toHaveAccessibleName("播放")
    await expect(page.getByTestId("btn-variant-complete")).toHaveAccessibleName(/完整版/)
    await expect(page.getByTestId("btn-variant-edited")).toHaveAccessibleName(/剪辑版/)
    await expect(page.getByTestId("btn-stall-audio")).toHaveAccessibleName("让声音卡一下")
    await expect(page.getByTestId("btn-stall-visual")).toHaveAccessibleName("让画面卡一下")

    await page.keyboard.press("Tab")
    let reached = await playButton.evaluate((element) => element === document.activeElement)
    for (let attempt = 0; attempt < 25 && !reached; attempt += 1) {
      await page.keyboard.press("Tab")
      reached = await playButton.evaluate((element) => element === document.activeElement)
    }
    expect(reached).toBe(true)
    const focusStyle = await playButton.evaluate((element) => {
      const style = getComputedStyle(element)
      return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth }
    })
    expect(focusStyle.outlineStyle).not.toBe("none")
    expect(Number.parseFloat(focusStyle.outlineWidth)).toBeGreaterThan(0)

    await page.keyboard.press("Space")
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    const firstRunStart = (await readTracks(page)).audio?.currentTime ?? 0
    await expect
      .poll(async () => (await readTracks(page)).audio?.currentTime ?? 0, { timeout: 3000 })
      .toBeGreaterThan(firstRunStart + 0.15)
    await page.keyboard.press("Space")
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "paused")
    await page.keyboard.press("Enter")
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    const secondRunStart = (await readTracks(page)).audio?.currentTime ?? 0
    await expect
      .poll(async () => (await readTracks(page)).audio?.currentTime ?? 0, { timeout: 3000 })
      .toBeGreaterThan(secondRunStart + 0.15)
    await page.keyboard.press("Enter")
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "paused")

    const finalLayout = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    expect(finalLayout.scrollWidth).toBeLessThanOrEqual(finalLayout.innerWidth + 1)
    expect(errors).toEqual([])
  })

  test("拖动进度条走 scrub 三段式：一次手势只产生一对 seeking/seeked 并恢复播放", async ({
    page,
  }) => {
    const errors = trackErrors(page)
    await openDemo(page)
    await startCompletePlayback(page)
    await waitForSettledDrift(page)

    // The one-pair guarantee is about kernel transport events (the stream),
    // not element-level `seeking` events fired by lightweight scrubTo previews.
    const eventCount = (type: string) =>
      page.locator(`[data-testid="event-row"][data-event-type="${type}"]`).count()
    const beforeSeeking = await eventCount("seeking")
    const beforeSeeked = await eventCount("seeked")

    const slider = page.getByTestId("seek-slider")
    const box = await slider.boundingBox()
    expect(box).not.toBeNull()
    if (!box) throw new Error("seek slider has no bounding box")
    const y = box.y + box.height / 2
    const xAt = (fraction: number) => box.x + box.width * fraction
    await page.mouse.move(xAt(0.2), y)
    await page.mouse.down()
    await page.mouse.move(xAt(0.35), y, { steps: 6 })
    await page.mouse.move(xAt(0.5), y, { steps: 6 })
    await page.mouse.up()

    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    await expect
      .poll(async () => (await readTracks(page)).video?.paused, { timeout: 3000 })
      .toBe(false)
    await expect
      .poll(async () => (await readTracks(page)).audio?.currentTime ?? 0, { timeout: 5000 })
      .toBeGreaterThan(24)
    await expect
      .poll(async () => (await readTracks(page)).audio?.currentTime ?? 0, { timeout: 5000 })
      .toBeLessThan(40)
    await waitForSettledDrift(page)
    const tracks = await readTracks(page)
    expect(tracks.audio?.paused).toBe(false)
    expect(tracks.video?.paused).toBe(false)
    expect((await eventCount("seeking")) - beforeSeeking).toBe(1)
    expect((await eventCount("seeked")) - beforeSeeked).toBe(1)
    expect(errors).toEqual([])
  })

  test("画面卡顿期间暂停：恢复计时结束不会偷偷把画面拉起", async ({ page }) => {
    const errors = trackErrors(page)
    await openDemo(page)
    await startCompletePlayback(page)
    await waitForSettledDrift(page)

    await page.getByTestId("btn-stall-visual").click()
    await expect(page.getByTestId("metric-follower-buffering")).toHaveAttribute(
      "data-value",
      "true",
    )
    await expect(page.getByText("正在模拟画面卡顿")).toBeVisible()
    await page.getByTestId("btn-play-toggle").click()
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "paused")
    const pausedTracks = await readTracks(page)
    expect(pausedTracks.audio?.paused).toBe(true)

    // Synchronize on recovery completing (overlay gone), then give a buggy resume
    // a short grace window to show itself before asserting the paused state.
    await expect(page.getByText("正在模拟画面卡顿")).toBeHidden({ timeout: 5000 })
    await page.waitForTimeout(RECOVERY_GRACE_MS)
    const afterRecovery = await readTracks(page)
    expect(afterRecovery.audio?.paused).toBe(true)
    expect(afterRecovery.video?.paused).toBe(true)
    expect(
      Math.abs(
        (afterRecovery.video?.currentTime ?? 0) - (pausedTracks.video?.currentTime ?? 0),
      ),
    ).toBeLessThanOrEqual(0.05)
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "paused")
    await expect(page.getByTestId("metric-follower-buffering")).toHaveAttribute(
      "data-value",
      "false",
    )
    await expect(page.getByTestId("metric-follower-settling")).toHaveAttribute(
      "data-value",
      "false",
    )

    // The next explicit play brings both tracks back aligned. The follower is
    // started from the master's `playing` event, so wait for it to resume.
    await page.getByTestId("btn-play-toggle").click()
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    await expect
      .poll(async () => (await readTracks(page)).video?.paused, { timeout: 3000 })
      .toBe(false)
    await waitForSettledDrift(page)
    const resumed = await readTracks(page)
    expect(resumed.audio?.paused).toBe(false)
    expect(resumed.video?.paused).toBe(false)
    expect(errors).toEqual([])
  })

  test("声音卡顿期间暂停：buffering 收口，恢复计时后保持暂停，再播放对齐", async ({
    page,
  }) => {
    const errors = trackErrors(page)
    await openDemo(page)
    await startCompletePlayback(page)
    await waitForSettledDrift(page)

    await page.getByTestId("btn-stall-audio").click()
    await expect(page.getByTestId("metric-buffering")).toHaveAttribute("data-value", "true")
    await expect(page.getByText("正在模拟声音卡顿")).toBeVisible()
    await page.getByTestId("btn-play-toggle").click()
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "paused")
    await expect(page.getByTestId("metric-buffering")).toHaveAttribute("data-value", "false")
    await expect(page.getByTestId("metric-buffering-chip")).toBeVisible()
    // While the audio injection is active its `paused` getter is masked to false,
    // so only the follower can be observed as paused until recovery restores it.
    const pausedTracks = await readTracks(page)
    expect(pausedTracks.video?.paused).toBe(true)

    await expect(page.getByText("正在模拟声音卡顿")).toBeHidden({ timeout: 5000 })
    await page.waitForTimeout(RECOVERY_GRACE_MS)
    const afterRecovery = await readTracks(page)
    expect(afterRecovery.audio?.paused).toBe(true)
    expect(afterRecovery.video?.paused).toBe(true)
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "paused")
    await expect(page.getByTestId("metric-buffering")).toHaveAttribute("data-value", "false")
    await expect(page.getByTestId("metric-buffering-chip")).toBeVisible()

    await page.getByTestId("btn-play-toggle").click()
    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    await expect
      .poll(async () => (await readTracks(page)).video?.paused, { timeout: 3000 })
      .toBe(false)
    await waitForSettledDrift(page)
    const resumed = await readTracks(page)
    expect(resumed.audio?.paused).toBe(false)
    expect(resumed.video?.paused).toBe(false)
    await expect(page.getByTestId("metric-buffering")).toHaveAttribute("data-value", "false")
    await expect(page.getByTestId("metric-buffering-chip")).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test("指针在滑块外释放：仍然结束拖动，只产生一对 seeking/seeked", async ({ page }) => {
    const errors = trackErrors(page)
    await openDemo(page)
    await startCompletePlayback(page)
    await waitForSettledDrift(page)

    const eventCount = (type: string) =>
      page.locator(`[data-testid="event-row"][data-event-type="${type}"]`).count()
    const beforeSeeking = await eventCount("seeking")
    const beforeSeeked = await eventCount("seeked")

    const slider = page.getByTestId("seek-slider")
    const box = await slider.boundingBox()
    expect(box).not.toBeNull()
    if (!box) throw new Error("seek slider has no bounding box")
    const y = box.y + box.height / 2
    await page.mouse.move(box.x + box.width * 0.2, y)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.45, y, { steps: 6 })
    // Release below the viewport (outside the slider and the page); the slider's
    // pointer capture still delivers pointerup, ending the scrub with one seek.
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height + 260, {
      steps: 6,
    })
    await page.mouse.up()

    await expect(page.getByTestId("metric-status")).toHaveAttribute("data-value", "playing")
    await expect
      .poll(async () => (await readTracks(page)).video?.paused, { timeout: 3000 })
      .toBe(false)
    await expect
      .poll(async () => (await readTracks(page)).audio?.currentTime ?? 0, { timeout: 5000 })
      .toBeGreaterThan(16)
    await waitForSettledDrift(page)
    const settled = await readTracks(page)
    expect(settled.audio?.currentTime ?? 0).toBeLessThan(45)
    expect((await eventCount("seeking")) - beforeSeeking).toBe(1)
    expect((await eventCount("seeked")) - beforeSeeked).toBe(1)
    expect(errors).toEqual([])
  })
})
