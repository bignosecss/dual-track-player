import { describe, expect, it } from "vitest"
import {
  formatClock,
  formatSecondsValue,
  formatSignedSeconds,
  formatTimestamp,
} from "./format"

describe("format helpers", () => {
  it("formats signed drift values with three decimals", () => {
    expect(formatSignedSeconds(0.0124)).toBe("+0.012")
    expect(formatSignedSeconds(-0.0124)).toBe("-0.012")
    expect(formatSignedSeconds(0)).toBe("+0.000")
    expect(formatSignedSeconds(-0)).toBe("+0.000")
    expect(formatSignedSeconds(Number.NaN)).toBe("+0.000")
  })

  it("formats machine-readable decimal seconds", () => {
    expect(formatSecondsValue(12.3456)).toBe("12.346")
    expect(formatSecondsValue(null)).toBe("0.000")
    expect(formatSecondsValue(-4)).toBe("0.000")
    expect(formatSecondsValue(Number.POSITIVE_INFINITY)).toBe("0.000")
  })

  it("formats clock labels as mm:ss", () => {
    expect(formatClock(0)).toBe("00:00")
    expect(formatClock(9.9)).toBe("00:09")
    expect(formatClock(60)).toBe("01:00")
    expect(formatClock(125.8)).toBe("02:05")
    expect(formatClock(null)).toBe("00:00")
  })

  it("formats event timestamps deterministically", () => {
    expect(formatTimestamp(0)).toBe("00:00:00.000")
    expect(formatTimestamp(3_723_456)).toBe("01:02:03.456")
    expect(formatTimestamp(Number.NaN)).toBe("00:00:00.000")
  })
})
