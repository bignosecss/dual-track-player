import { INVARIANTS } from "./registry"

const HEADER = `<!-- 由 src/testing/invariants/registry.ts 生成，不要手改。 -->
<!-- 重写：pnpm --filter dual-track-player invariants:write -->

# Player 不变量（PBT 事实来源）

本文件是 \`dual-track-player\` 可断言性质的**唯一清单**。每一条都由
\`src/testing/invariants/invariants.test.ts\` 在随机场景（fast-check）与固定场景下检查；
新增、修改、删除断言只改注册表，然后跑一次生成命令，测试会校验两边逐字一致。

- 检查命令：\`pnpm --filter dual-track-player test\`
- 重新生成：\`pnpm --filter dual-track-player invariants:write\`
- 当前条数：${INVARIANTS.length}

| ID | 可断言的机制 | 破坏后的后果 |
| --- | --- | --- |
`

function cell(text: string): string {
  return text.replaceAll("|", "\\|")
}

/** 确定性渲染：同一份注册表永远得到同一份文档。 */
export function renderInvariants(): string {
  const rows = INVARIANTS.map(
    (invariant) =>
      `| \`${invariant.id}\` | **${cell(invariant.title)}**：${cell(invariant.statement)} | ${cell(invariant.consequence)} |`,
  )
  return `${HEADER}${rows.join("\n")}\n`
}
