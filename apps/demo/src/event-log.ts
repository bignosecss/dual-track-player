import type {
  PlayerEvent,
  PlayerEventRecord,
  PlayerSnapshot,
} from "dual-track-player"
import { formatSecondsValue, formatSignedSeconds } from "./format"

export type EventRoleLabel = "master" | "follower" | ""

export interface EventLogRow {
  id: number
  at: number
  type: PlayerEvent["type"]
  role: EventRoleLabel
  detail: string
}

export const EVENT_STREAM_CAPACITY = 80

function seconds(value: number): string {
  return `${formatSecondsValue(value)}s`
}

export function resolveEventRole(
  event: PlayerEvent,
  snapshot: PlayerSnapshot,
): EventRoleLabel {
  if ("role" in event) {
    if (event.role === snapshot.group.master) return "master"
    if (event.role === snapshot.group.follower) return "follower"
  }
  return ""
}

export function describePlayerEvent(event: PlayerEvent): string {
  switch (event.type) {
    case "sourcechange":
      return `item=${event.itemId} · variant=${event.variant} · playedMs=${event.playedMs}`
    case "play":
    case "pause":
    case "playing":
    case "waiting":
      return `role=${event.role} · position=${seconds(event.position)} · variant=${event.variant}`
    case "seeking":
    case "seeked":
      return `${seconds(event.from)} → ${seconds(event.to)} · variant=${event.variant}`
    case "variantchange":
      return `${event.from ?? "none"} → ${event.to} · position=${seconds(event.position)}`
    case "ratechange":
      return `playbackRate=${event.value.toFixed(2)}`
    case "volumechange":
      return `volume=${event.volume.toFixed(2)} · muted=${event.muted}`
    case "texttrackchange":
      return `enabled=${event.enabled}`
    case "blocked":
      return `autoplay blocked · position=${seconds(event.position)} · variant=${event.variant}`
    case "error":
      return `role=${event.role} · code=${event.code} · position=${seconds(event.position)} · variant=${event.variant}${event.message ? ` · ${event.message}` : ""}`
    case "ended":
      return `position=${seconds(event.position)} · variant=${event.variant}`
    case "resync":
      return `drift=${formatSignedSeconds(event.drift)}s · corrected=${event.corrected} · variant=${event.variant}`
    case "heartbeat":
      return `variant=${event.variant} · position=${seconds(event.position)} · duration=${event.duration === null ? "null" : seconds(event.duration)} · playedMs=${event.playedMs}`
  }
}

export function createEventRow(
  record: PlayerEventRecord,
  snapshot: PlayerSnapshot,
  id: number,
): EventLogRow {
  return {
    id,
    at: record.at,
    type: record.event.type,
    role: resolveEventRole(record.event, snapshot),
    detail: describePlayerEvent(record.event),
  }
}

export function appendEventRow(
  rows: readonly EventLogRow[],
  row: EventLogRow,
  capacity: number = EVENT_STREAM_CAPACITY,
): EventLogRow[] {
  if (capacity <= 0) return []
  return [row, ...rows].slice(0, capacity)
}
