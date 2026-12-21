import type { PlayerSnapshot } from "dual-track-player"

export interface BufferingDisplay {
  /** Value the panel shows (display semantics; the kernel snapshot stays unchanged). */
  value: boolean
  /** True when the paused display masks a kernel buffering bit. */
  masked: boolean
  /** Human hint for the metric card. */
  hint: string
}

/**
 * Display-layer projection of the kernel `buffering` flag.
 *
 * The frozen kernel keeps `snapshot.buffering` true when a master `waiting`
 * was followed by a pause (`waiting` sets it, `pause` never clears it, the
 * next `playing` does). While paused — and only when no variant switch is
 * pending, because a pending switch freezes `status` at `paused` and carries
 * its own buffering — the demo shows `false` and marks the value as masked.
 * A pending switch shows the kernel value together with a switch hint.
 */
export function resolveBufferingDisplay(
  snapshot: Pick<PlayerSnapshot, "status" | "pendingVariant" | "buffering">,
): BufferingDisplay {
  if (snapshot.pendingVariant !== null) {
    return { value: snapshot.buffering, masked: false, hint: "切换新版本中" }
  }
  if (snapshot.status === "paused") {
    return snapshot.buffering
      ? { value: false, masked: true, hint: "暂停时按显示语义掩码" }
      : { value: false, masked: false, hint: "master 卡顿" }
  }
  return { value: snapshot.buffering, masked: false, hint: "master 卡顿" }
}
