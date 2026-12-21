function finiteNonNegative(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0
  return value
}

export function formatSignedSeconds(value: number): string {
  if (!Number.isFinite(value)) return "+0.000"
  const rounded = Math.round(value * 1000) / 1000
  const normalized = rounded === 0 ? 0 : rounded
  const sign = normalized < 0 ? "-" : "+"
  return `${sign}${Math.abs(normalized).toFixed(3)}`
}

export function formatSecondsValue(value: number | null | undefined): string {
  return finiteNonNegative(value).toFixed(3)
}

export function formatClock(value: number | null | undefined): string {
  const totalSeconds = Math.floor(finiteNonNegative(value))
  const minutes = Math.floor(totalSeconds / 60)
    .toString()
    .padStart(2, "0")
  const seconds = (totalSeconds % 60).toString().padStart(2, "0")
  return `${minutes}:${seconds}`
}

export function formatTimestamp(epochMs: number): string {
  if (!Number.isFinite(epochMs)) return "00:00:00.000"
  return new Date(epochMs).toISOString().slice(11, 23)
}
