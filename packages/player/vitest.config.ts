import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    // 内核为纯逻辑 + 注入式 adapter（见 design §10）：
    // 状态机与同步引擎都在 node 环境下用假 adapter 驱动，不需要 DOM。
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
})
