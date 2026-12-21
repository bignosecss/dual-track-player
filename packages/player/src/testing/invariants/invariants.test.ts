import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { INVARIANTS, checkTrace } from "./registry"
import { renderInvariants } from "./render"
import { FIXED_SCENARIOS, runScenario, scenarioArb } from "./scenario"

const DOC_PATH = fileURLToPath(
  new URL("../../../INVARIANTS.md", import.meta.url),
)

describe("player 不变量（property-based）", () => {
  it("固定场景全部成立，且每条不变量至少被触发一次", () => {
    const coverage = Object.fromEntries(
      INVARIANTS.map((invariant) => [invariant.id, 0]),
    )
    for (const scenario of FIXED_SCENARIOS) {
      const trace = runScenario(scenario)
      const result = checkTrace(trace)
      for (const [id, count] of Object.entries(result)) {
        coverage[id] += count
      }
    }
    const untouched = Object.entries(coverage).filter(
      ([, count]) => count === 0,
    )
    expect(untouched).toEqual([])
  })

  it("随机场景（fast-check）全部成立", () => {
    const coverage = Object.fromEntries(
      INVARIANTS.map((invariant) => [invariant.id, 0]),
    )
    // 固定 seed：CI 上可复现；排查/扩跑用 PBT_SEED=<n> 覆盖。
    const seed = process.env.PBT_SEED ? Number(process.env.PBT_SEED) : 20261104
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const trace = runScenario(scenario)
        const result = checkTrace(trace)
        for (const [id, count] of Object.entries(result)) {
          coverage[id] += count
        }
      }),
      {
        numRuns: 200,
        seed,
        // 失败时打印能直接重放的路径（fast-check 的 counterexample 里就是完整场景）。
        verbose: fc.VerbosityLevel.Verbose,
      },
    )
    const untouched = Object.entries(coverage).filter(
      ([, count]) => count === 0,
    )
    expect(untouched).toEqual([])
  })

  it("INVARIANTS.md 与注册表逐字一致", () => {
    const expected = renderInvariants()
    if (process.env.UPDATE_INVARIANTS === "1") {
      writeFileSync(DOC_PATH, expected)
      return
    }
    expect(readFileSync(DOC_PATH, "utf8")).toBe(expected)
  })
})
