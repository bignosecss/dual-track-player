import { afterEach, describe, expect, it, vi } from "vitest"
import {
  createStallInjector,
  type StallElement,
  type StallTarget,
} from "./fault-injection"

class FakeMediaElement extends EventTarget implements StallElement {
  private pausedValue = false
  currentTime = 1
  pauseCalls = 0
  playCalls = 0
  waitingEvents = 0
  pauseEvents = 0

  constructor() {
    super()
    this.addEventListener("waiting", () => {
      this.waitingEvents += 1
    })
    this.addEventListener("pause", () => {
      this.pauseEvents += 1
    })
  }

  get paused(): boolean {
    return this.pausedValue
  }

  physicalPaused(): boolean {
    return this.pausedValue
  }

  pause(): void {
    this.pauseCalls += 1
    this.pausedValue = true
  }

  play(): Promise<void> {
    this.playCalls += 1
    this.pausedValue = false
    return Promise.resolve()
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe("fault injection", () => {
  it("freezes playback while reporting paused=false, then resumes", () => {
    vi.useFakeTimers()
    const element = new FakeMediaElement()
    const states: Array<StallTarget | null> = []
    const injector = createStallInjector({
      durationMs: 1400,
      resolveElement: () => element,
      onStateChange: (state) => states.push(state),
    })

    expect(injector.start("visual")).toBe(true)
    expect(element.pauseCalls).toBe(1)
    expect(element.waitingEvents).toBe(1)
    expect(element.physicalPaused()).toBe(true)
    expect(element.paused).toBe(false)
    expect(injector.getActiveTarget()).toBe("visual")
    expect(injector.start("audio")).toBe(false)
    expect(element.pauseCalls).toBe(1)

    vi.advanceTimersByTime(1399)
    expect(element.playCalls).toBe(0)
    vi.advanceTimersByTime(1)
    expect(element.playCalls).toBe(1)
    expect(element.physicalPaused()).toBe(false)
    expect(element.paused).toBe(false)
    expect(element.pauseEvents).toBe(0)
    expect(injector.getActiveTarget()).toBeNull()
    expect(states).toEqual(["visual", null])
  })

  it("does not resume when the transport left playing during the injection", () => {
    vi.useFakeTimers()
    const element = new FakeMediaElement()
    let transportPlaying = true
    const injector = createStallInjector({
      durationMs: 1400,
      resolveElement: () => element,
      shouldResume: () => transportPlaying,
      onStateChange: () => {},
    })

    expect(injector.start("visual")).toBe(true)
    expect(element.physicalPaused()).toBe(true)
    expect(element.paused).toBe(false)

    // The user pauses the transport mid-stall: recovery must not call play(),
    // and it delivers the swallowed pause event so kernel health can settle.
    transportPlaying = false
    vi.advanceTimersByTime(1400)
    expect(element.playCalls).toBe(0)
    expect(element.physicalPaused()).toBe(true)
    expect(element.paused).toBe(true)
    expect(element.pauseEvents).toBe(1)
    expect(injector.getActiveTarget()).toBeNull()
  })

  it("cancels without resuming the underlying element", () => {
    vi.useFakeTimers()
    const element = new FakeMediaElement()
    const states: Array<StallTarget | null> = []
    const injector = createStallInjector({
      durationMs: 1400,
      resolveElement: () => element,
      onStateChange: (state) => states.push(state),
    })
    expect(injector.start("audio")).toBe(true)
    vi.advanceTimersByTime(400)
    injector.cancel()
    expect(element.paused).toBe(true)
    expect(element.playCalls).toBe(0)
    vi.advanceTimersByTime(2000)
    expect(element.playCalls).toBe(0)
    expect(states).toEqual(["audio", null])
  })

  it("refuses missing or already-paused elements", () => {
    const paused = new FakeMediaElement()
    paused.pause()
    const injector = createStallInjector({ resolveElement: () => paused })
    expect(injector.start("visual")).toBe(false)

    const missing = createStallInjector({ resolveElement: () => null })
    expect(missing.start("audio")).toBe(false)
  })
})
