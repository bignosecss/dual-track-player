export type StallTarget = "audio" | "visual"

export const DEFAULT_STALL_DURATION_MS = 1400

export interface StallElement extends EventTarget {
  readonly paused: boolean
  readonly currentTime: number
  readonly ownerDocument?: Document | null
  pause(): void
  play(): Promise<void>
}

export interface StallInjectorOptions {
  durationMs?: number
  resolveElement(target: StallTarget): StallElement | null
  onStateChange?(target: StallTarget | null): void
  /**
   * Whether the recovery timer should call `play()` on the injected element.
   * The app passes a transport-intent check: if the user paused (or otherwise
   * left `playing`) during the injection, recovery only restores the element's
   * `paused` getter and listeners, so a muted follower is never resumed behind
   * a paused status. Defaults to always resuming.
   */
  shouldResume?(): boolean
}

export interface StallInjector {
  start(target: StallTarget): boolean
  cancel(): void
  getActiveTarget(): StallTarget | null
}

interface PauseGuard {
  target: EventTarget
  listener: EventListener
}

interface ActiveStall {
  target: StallTarget
  element: StallElement
  ownPausedDescriptor: PropertyDescriptor | undefined
  pauseGuards: PauseGuard[]
  timer: ReturnType<typeof setTimeout> | null
}

function installPauseGuards(element: StallElement): PauseGuard[] {
  const guards: PauseGuard[] = []
  const listener: EventListener = (event) => {
    if (event.target === element) event.stopPropagation()
  }
  guards.push({ target: element, listener })
  const ownerDocument = element.ownerDocument ?? null
  if (ownerDocument) {
    guards.push({ target: ownerDocument, listener })
  }
  for (const guard of guards) {
    guard.target.addEventListener("pause", guard.listener, true)
  }
  return guards
}

function removePauseGuards(guards: readonly PauseGuard[]): void {
  for (const guard of guards) {
    guard.target.removeEventListener("pause", guard.listener, true)
  }
}

function restorePausedDescriptor(
  element: StallElement,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(element, "paused", descriptor)
  } else {
    Reflect.deleteProperty(element, "paused")
  }
}

function releaseStall(active: ActiveStall): void {
  if (active.timer !== null) clearTimeout(active.timer)
  removePauseGuards(active.pauseGuards)
  restorePausedDescriptor(active.element, active.ownPausedDescriptor)
}

export function createStallInjector(options: StallInjectorOptions): StallInjector {
  const durationMs = options.durationMs ?? DEFAULT_STALL_DURATION_MS
  let active: ActiveStall | null = null

  function recover(stall: ActiveStall): void {
    if (active !== stall) return
    active = null
    if (stall.timer !== null) clearTimeout(stall.timer)
    const shouldResume = options.shouldResume?.() ?? true
    let playResult: Promise<void> | null = null
    if (shouldResume) {
      try {
        playResult = stall.element.play()
      } catch {
        // Synchronous play() failure: the kernel still learns from media events.
        playResult = null
      }
    }
    removePauseGuards(stall.pauseGuards)
    restorePausedDescriptor(stall.element, stall.ownPausedDescriptor)
    if (shouldResume) {
      if (playResult) {
        // Rejections surface to the kernel as media events (blocked / error).
        void playResult.catch(() => {})
      }
    } else {
      // The element's own pause event was swallowed during the injection and the
      // transport paused meanwhile; deliver it now so kernel health (e.g.
      // followerBuffering) settles instead of staying frozen at the stall state.
      try {
        stall.element.dispatchEvent(new Event("pause"))
      } catch {
        // The transport is already paused; health clears on the next resume.
      }
    }
    options.onStateChange?.(null)
  }

  return {
    start(target: StallTarget): boolean {
      if (active) return false
      const element = options.resolveElement(target)
      if (!element || element.paused) return false

      const ownPausedDescriptor = Object.getOwnPropertyDescriptor(element, "paused")
      const pauseGuards = installPauseGuards(element)
      Object.defineProperty(element, "paused", {
        configurable: true,
        enumerable: false,
        get: () => false,
      })

      const stall: ActiveStall = {
        target,
        element,
        ownPausedDescriptor,
        pauseGuards,
        timer: null,
      }
      active = stall
      try {
        element.pause()
        element.dispatchEvent(new Event("waiting"))
      } catch {
        active = null
        releaseStall(stall)
        return false
      }

      stall.timer = setTimeout(() => recover(stall), durationMs)
      options.onStateChange?.(target)
      return true
    },

    cancel(): void {
      const stall = active
      if (!stall) return
      active = null
      releaseStall(stall)
      options.onStateChange?.(null)
    },

    getActiveTarget(): StallTarget | null {
      return active?.target ?? null
    },
  }
}
