# 2026-12-21 — 活架构图：用 architecture-diagram skill 画出双轨播放回路

- 状态：implemented
- 范围：`docs/architecture/`

## Context

仓库的内核由一条单向状态流闭环构成：媒体元素事件 → `MediaGroup` → `PlayerMachine` → 快照 → UI，UI 只 `dispatch(command)` 写回；完整音频是唯一主时钟，静音循环视频是按 `planFollowerSync` 纯规则落位的从轨。这条回路目前只以文字、表格和 146 个测试存在。需要一张随代码一起被检查的图形化架构说明：读者一屏看懂主路径，作者改动模块、标签或时间线时门禁会失败。

## Decision

- `docs/architecture/` 交付一张 10 s 无缝循环的等距建筑图（living architecture diagram），按 `architecture-diagram` skill（composed on `isometric-technical-drawing`）落地：`isometric.mjs` 是上游投影内核的原样拷贝；`tokens.mjs`、`spec.mjs`、`cdp.mjs`、`build-page.mjs`、`render.mjs`、`check-page.mjs`、`measure-text.mjs`、`drawing.test.mjs` 的通用部分来自 skill 并保持契约（仅把 `drawing.test.mjs` 里一处多余的正则转义 `\[` 改为 `[` 以满足 oxlint，匹配行为不变；`build-page.mjs` 的页面模板把 `lang` 设为 `zh-CN` 并加入内联 SVG data-URI favicon，使中文页面不自带根域 `/favicon.ico` 404；`render.mjs` 写出 SVG 时把字符串自带的结尾换行归一化为恰好一个）。
- 场景（`drawing.mjs`）沿 x 轴排布 8 个部件，每个都对应真实模块：`demo UI`（消费方界面，见 `apps/demo/README.md`）→ `react bindings`（`packages/player/src/react/`）→ `core · createPlayer`（`src/core/{player,machine,derive}.ts`）→ `MediaGroup`（`src/media/group.ts`）与 `planFollowerSync`（`src/media/follower-sync.ts`）→ `audio · master` 与 `video · follower`（`createDomAdapter` 接的 `<audio>` 与静音循环 `<video>`）→ `testing & boundary`（`src/testing/`、13 条 PBT 不变量、`INVARIANTS.md`、`scripts/check-boundary.mjs`）。前廊总线上的三枚 accent pip 讲完整条回路：command（demo → MediaGroup）、受守卫的 follower seek（planFollowerSync → video）、事件 / 快照回流（右端 U 形弯 → demo）。
- 主题走 skill 默认：`TOKENS = BDESIGN_TOKENS`、`TOKENS_SOURCE = "bdesign"`。仓库没有自己的 DESIGN.md 或 token 表，因此不手改任何 hex，对比度与"顶面最亮"门禁由默认 token 自带。
- 时间线（`T`，30 fps，`HOLD_TIME = 5.7`）：0–0.5 s idle（部件平躺在板上的槽里、零 accent）→ 0.5–3.0 s 按阅读顺序升起（0.3 s 错峰、0.4 s 升起，就位即用 0.3 s 点亮灯与数据细节）→ 2.2–5.3 s 三枚 pip 沿总线行进并停靠 → 4.2–5.1 s 四格验收灯依次点亮 → 5.4–7.7 s hold（导出静帧取此帧）→ 7.7–8.5 s 逆序复位（pip 立即消失，灯 0.3 s 熄灭、部件 0.4 s 沉回槽内，均 30 ms 错峰且顺序相反）→ 8.5–10.0 s 与第 0 帧逐字节一致。
- 标签宽度全部用 `measure-text.mjs` 在真实 Chrome 中量出后写进 `LABELS[].w`；A / B 两级标签行错落排布，leader 不穿过任何文字，锚点落在各自部件顶面的安静处。
- 画幅与导出：顶部标签行上方留 `TOP_GAP = 24` 顶距（`drawing.mjs`），使标签不贴画幅上沿、上下留白均衡；导出尺寸为 PNG 1440×1038（@2x 2880×2076）、SVG viewBox 1440×1038、MP4 1440×1080（letterbox top 21，300 帧）、GIF 960×692（125 帧），`manifest.json` 记录 `height: 1038` 与当前 `sourceHash`。
- `drawing.test.mjs` 底部追加 7 条项目不变量：冻结默认值（bdesign / basename / 1440 / 10 s / 30 fps / 部件顺序）、hold 帧的标签 / 灯 / 验收格 / 停靠 pip 计数、idle 帧零 accent、顺序升起与逆序复位、时间线相位、锚点在顶面且标签在画幅内、标题与描述点名每个部件。
- 文档与展示：`docs/architecture/README.md` 记录部件映射、节拍表、颜色表、重现命令与根 README 的英文 `<picture>` 嵌入片段（light/dark GIF、width 880、描述性 alt、页面与 MP4 链接）；根 `README.md` 用该 `<picture>` 块展示架构图。Pages workflow 把自包含的 `docs/architecture/index.html` 复制进 `apps/demo/dist/architecture/`，交互页在线地址为 <https://bignosecss.github.io/dual-track-player/architecture/index.html>，demo 页头的「活架构图」与根 README 的 interactive 链接都指向它。

## Why

- 图形由测试守门比截图可靠：通用契约锁住纯函数帧、样式作用域、标签宽度与锚点碰撞；项目不变量把部件顺序、hold / idle 状态与复位方向钉死；导出测试用 ffprobe 检查编码后的 MP4 / GIF（编解码、帧数、faststart、循环、调色板上限）与源哈希，陈旧导出无法冒充通过。改标签文案却忘了在 Chrome 里重测宽度，`drawing.test.mjs` 会直接失败。
- 选用 bdesign 默认主题而不是另挑颜色：仓库没有 DESIGN.md，默认 token 表自带对比度与顶面最亮的门禁，避免在一张说明图里引入第二套设计系统。
- 动画语义锚在模块角色上：升起 = 模块进入回路，灯亮 = 该模块有数据 / 状态职责，pip = 命令 / seek / 事件流；静态 hold 帧就是完整架构图，动态只是把同一份信息按阅读顺序展开再逆序收回。

## Given up

- `render.mjs` 仍不在 CI：它需要真实 Chrome 与 `ffmpeg` 且会改写导出。CI 的 `checks` job 安装 `ffmpeg` 后运行 `node --test docs/architecture/drawing.test.mjs`，`e2e` job 在安装 Chrome 后运行 `node docs/architecture/check-page.mjs`（19 项交互检查）。
- 没有做像素级截图回归：标签与几何由 `labelSpans()`、锚点断言和导出测试覆盖，最终 light / dark PNG 与抽帧由人工 Read 检查兜底。
- 没有改动 skill 的通用脚本、没有 fork `isometric.mjs`，页面不引用任何外部字体或脚本（自包含、离线可用）。

## Verify

- `node --test docs/architecture/drawing.test.mjs`：15 / 15 通过（8 条通用契约 + 7 条项目不变量，含 MP4 / GIF / 清单新鲜度检查）；CI 的 `checks` job 安装 `ffmpeg` 后也运行该测试。
- `node docs/architecture/build-page.mjs --check`：exit 0（`index.html` 自包含且与源码同步）。
- `node docs/architecture/check-page.mjs`：真实 headless Chrome 19 项交互检查全部通过（播放、暂停冻结、Auto / Light / Dark、reduced motion 初始与运行期、恢复动画）；本地与 CI `e2e` job 均运行。
- `node docs/architecture/render.mjs`：产出 SVG、PNG @1x/@2x（light/dark）、MP4（light/dark）、GIF（light/dark）与 `exports/manifest.json`（`video: true`，`sourceHash` 与当前源码一致）。
- `pnpm check`：lint + boundary + sanitize + typecheck + 内核 146 个测试与 demo 20 个单测全绿。
