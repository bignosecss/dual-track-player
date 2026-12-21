# 2026-12-21 — 脱敏双轨 demo、真实 Chrome e2e 与 Pages 配置

- 状态：implemented
- 范围：`apps/demo/`、`.github/workflows/`、根 `package.json` scripts

## Context

公开仓库需要一个无需后端、无第三方素材的浏览器 demo，把内核的双轨协议（master 唯一时间源、循环 follower、settling 守卫、变体切换即 master 选举）变成肉眼可见、可自动验证的交付物。同时需要一个稳定、可重复的真实浏览器回归套件与静态部署路径，让 demo 可以在 GitHub Pages 的 `/dual-track-player/` 子路径下直接访问。

## Decision

- `apps/demo` 使用 Vite + React 19 + TypeScript + 纯 CSS，固定 `base: "/dual-track-player/"`，中文工作台界面，`autoPlay: false`。媒体 URL 全部由 `import.meta.env.BASE_URL` 派生；UI 只读 `PlayerSnapshot` / `PlayerGroupHealth` 并 `dispatch(command)`，事件流来自 `subscribeEvents`（最新在上，容量 80）。
- 合成素材三件套入库：`public/media/complete-audio.m4a`（60s AAC-LC 音频 master）、`visual-loop.mp4`（8s H.264 High 静音循环 follower，烧录 `LOOP` / `FRAME` / 进度条）、`edited.mp4`（20s H.264 + AAC 单视频 master），合计 `< 5 MB`。`scripts/generate-media.sh` 用 ffmpeg 合成音轨与编码、用 `scripts/render-frames.swift`（CoreGraphics/CoreText）光栅化烧录文字，支持 `FFMPEG` / `FFPROBE` / `SWIFT` / `FONT_FILE` 覆盖，可重复运行并校验总大小。
- 故障注入是 demo 层模拟：在目标 `<audio>` 或 `<video>` 上调用 `pause()` 冻结真实播放，用 capture 监听吞掉随之而来的 `pause`，临时把元素实例的 `paused` getter 固定为 `false` 并派发 `waiting`；约 1.4s 后调用 `play()` 并还原，让浏览器自然发出 `playing`。内核只看到与真实缓冲欠载一致的信号序列（`waiting` → `playing`），不修改内核、不绕过命令。若注入期间用户暂停（主时钟 `status` 不再是 `playing`），恢复计时只还原 getter 与监听、不调用 `play()`，并补发一次元素 `pause` 事件让 `followerBuffering` 等健康度收口，画面/声音保持暂停，下一次显式播放再由内核起播协议重新对齐；变体切换等待提交（`pendingVariant` 非空）期间故障按钮禁用。master 卡顿期间暂停时，冻结内核的 `buffering` 位在恢复前保持 `true`；demo 通过 `resolveBufferingDisplay`（`src/display.ts`，5 条单测）在 `status=paused && pendingVariant === null` 时把指标掩码为 `false` 并显示「掩码」小标（`metric-buffering-chip`，e2e 第 9 条断言出现/消失），有挂起切换时不掩码且 hint 为「切换新版本中」，内核未改。
- 进度条指针拖动走内核三段式实时预览：`pointerdown` 发 `scrubStart`，拖动期间每个 `input` 发 `scrubTo`（轻量落位、不发 seek 事件），`pointerup` 发 `scrubEnd`（一次正式 seek 并按拖动前意图恢复）；按下未改变位置、`pointercancel` 或失焦发 `scrubCancel`。键盘方向键与程序化 `change`（如 e2e 的 `.fill()`）没有指针会话，直接 `seek`。指针按下时调用 `setPointerCapture`（窗口外释放也能收到 `pointerup`），滑块按键会先取消遗留的指针会话；`pointercancel` / 失焦按系统取消发 `scrubCancel`（不产生 seek 事件，停在最后一次 `scrubTo` 的预览位置）。
- `apps/demo/tsconfig.json` 继承根 `tsconfig.base.json` 的严格设置，但关闭 `noUncheckedIndexedAccess` 与 `exactOptionalPropertyTypes`：demo 通过 workspace 导出直接编译内核 TS 源码，而 `packages/player/tsconfig.json` 本身未启用这两项；保留 `strict` 与 `noImplicitAny`，同时避免 `pnpm typecheck` 为冻结的内核源码报错。
- Playwright e2e 针对生产构建与 `vite preview`（端口 4174，`/dual-track-player/`）在真实 Google Chrome（`channel: "chrome"`，headless）中运行；`workers: 1`、`retries: 0`、`forbidOnly: true`（只拦截 `.only`）、spec 中不含 `skip` / `only` / `fixme`，捕获 `pageerror`、console error、失败请求与 HTTP ≥ 400。10 个用例覆盖完整版起播/无 seek storm、ended 后 seek+play 与直接重播、两类卡顿恢复、变体切换、375px 响应式与键盘可达、指针拖动进度条走 scrub 三段式（一次手势只产生一对 seeking/seeked）、画面卡顿期间暂停后恢复计时不偷偷续播（断言恢复后 `followerBuffering` / `followerSettling` 为 `false`）、声音卡顿期间暂停（`buffering` 指标按显示语义收口且恢复后保持暂停），以及指针在滑块外释放仍结束拖动。
- CI 的 `checks` job 增加 `pnpm check:sanitize`、`pnpm build:demo` 与 `node --test docs/architecture/drawing.test.mjs`（先 apt 安装 `ffmpeg`），新增 `e2e` job（PR 与 main push 均运行；探测预装 `google-chrome`，缺失时安装稳定版；失败上传 `apps/demo/playwright-report` 与 `apps/demo/test-results`；并在 Chrome 可用后运行 `node docs/architecture/check-page.mjs`）。仓库新增 `scripts/check-sanitize.mjs`（`pnpm check:sanitize`，接入 `pnpm check` 与 CI）用同一份编码名单扫描全部非忽略文本文件（tracked 与未跟踪）。新增 `.github/workflows/pages.yml`：仅在 CI 于 `main` 上由同仓库 `push` 触发并成功结束后由 `workflow_run` 触发（同时检查 `event == 'push'` 与 `head_repository`；并保留 `workflow_dispatch` 手动入口；checkout 使用 CI 的 `head_sha`），`contents: read` / `pages: write` / `id-token: write`，`pages` concurrency，`build` 构建 demo、把自包含的 `docs/architecture/index.html` 复制进 `dist/architecture/` 并上传 `apps/demo/dist`，`deploy` 使用 `actions/deploy-pages`。

## Why

- demo 直接消费 `packages/player` 的 workspace 导出与冻结类型，保证公开演示和内核契约同源，不会长出第二套播放器实现；几何布局固定 `16/9`，避免舞台 CLS。
- 真实 Chrome 是本地能稳定解码 H.264/AAC 的浏览器；对生产构建 + 子路径 preview 跑 e2e，可以同时兜住 `base`、媒体 URL 与编码配置错误。
- 在元素/事件层模拟卡顿让 e2e 可重复观察 `buffering` / `followerBuffering` / `drift` 与恢复对表，不依赖网络或解码器随机性；同时验证真实元素 `pause()` 与 `play()` 的媒体时钟冻结与恢复。
- 素材入库让克隆后无需 ffmpeg/Swift 即可运行 demo、跑 e2e 与部署 Pages；CI 不需要在 Linux 复刻 CoreText 渲染。

## Given up

- 没有实现 `syncMode: "continuous"`（drift 阈值 + playbackRate 微调）；循环视觉轨按内核当前 transport 同步即可满足 demo，等有等长长视频源时再按 `docs/design/kernel.md §5` 做。
- 没有覆盖 Chrome 之外的浏览器、真实弱网或解码错误注入；故障注入是事件层模拟，不是内核特性。
- 没有把素材生成做成跨平台：再生成依赖 macOS Swift/CoreText、字体与带 `libx264` / `aac` 的 ffmpeg。
- 没有引入 jsdom / Testing Library 组件测试；demo 单测聚焦纯函数与注入器状态机，DOM 与媒体行为交给真实 Chrome e2e。
- Pages 不随任意 push 直接发布：只有 CI 在 `main` 上成功后的 `workflow_run` 或维护者手动 `workflow_dispatch` 才部署；在线地址见根 README。
- settling 守卫的置位瞬间与抑制路径由内核单测、属性测试与 `follower-seek-settling` 不变量证明；真实 Chrome e2e 观测的是恢复后的稳定态（`followerSettling=false`、drift 收敛、恢复窗口 follower 的 seek 有界）。

## Verify

- `pnpm install --frozen-lockfile`
- `pnpm check`：lint + boundary + sanitize + typecheck 全绿；内核 146 个测试与 demo 20 个单测全部通过。
- `pnpm check:sanitize`：全部非忽略文本文件 0 命中；未跟踪与已暂存的泄漏夹具实测都以非零状态失败。
- `pnpm build:demo`：产出 `apps/demo/dist`，`dist/index.html` 资源引用带 `/dual-track-player/` 前缀。
- `pnpm test:e2e`：10 个真实 Chrome 用例通过，无 skip，连跑两次全绿。
- `ffprobe`：三个媒体时长分别为 60.0s / 8.0s / 20.0s（±0.1s），合计 1,703,019 bytes（< 5 MB）。
- `pnpm --filter demo preview --port 4174 --strictPort` 后 `/dual-track-player/` 与资源返回 200，无 404。
- 脱敏 grep（brief 指定的旧产品名/业务名）在 `apps/demo`、`AGENTS.md`、`.github` 中 0 命中；`git status` 干净。
