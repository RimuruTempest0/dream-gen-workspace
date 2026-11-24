# infinite-canvas 可借鉴性调研（commit 9cd3dea，2026-10-25，MIT）

> 方法：浅克隆源码后只读阅读，未运行、未安装任何内容。下文路径相对于仓库根目录。

## 1. 生成层

**作用**：生成由前端发起，直接带 Key 调用 OpenAI、Gemini 或"脚本插件"接口。

- **上游输入怎么喂给下游**：`web/src/components/canvas/canvas-node-generation.ts:40-63` 沿 `connections` 收集上游节点。分组节点会展开，同一节点按 nodeId 去重。上游文本拼成 `【文本1】\n…` 附在提示词后面；图片、视频、音频分别进入三组参考列表。**参考的先后顺序就是连线数组的插入顺序**，没有单独的排序字段（文档里提到的 `inputOrder` 已不存在）。
- **配置节点的 @ 引用**：`buildComposerGenerationContext`（:66-126）把 `@[node:<id>]` 替换成"图片1、视频1"这类编号。只有被 @ 的资源才会发送；一个 token 都没有时，不带任何参考。这是"显式引用"语义，值得学。
- **资源节点的统一判定**：`lib/canvas/canvas-resource-references.ts:27-45`。如果当前节点连着配置节点，就取配置节点的输入，否则取自己的入边。
- **首尾帧**：`services/api/video.ts:149-181`、`:325`。参考图不超过 2 张走 `frames` 模式：第 1 张作 `first_frame`，第 2 张作 `last_frame`，同时重复写入 `images`。超过 2 张自动切到 `reference` 模式（字段 `image[]` + `images`）。另外还发送 `ratio`、`resolution_name`、`generate_audio`、`watermark`、`mode`、`video[]`、`audio[]`。**这是一份给 OpenAI 风格中转站"多发冗余字段"的现成清单**。
- **视频轮询与续跑**：`video.ts:50-60` 每 2.5 秒查一次，最多 120 次（约 5 分钟）。结果解析：先找 `video_url/result_url/url/content.*`，找不到且状态为 completed 时再请求 `/videos/{id}/content`。`assertVideoBlob` 能识别"HTTP 200 但正文是 JSON 错误"的情况。`project.tsx:319-395` 在任务创建后把 `videoTaskId` 写进节点；打开项目时，`resetInterruptedGeneration` 把其他 loading 节点标为"中断"，视频任务则保留并重新轮询（`canvas-generation-helpers.ts:126-147`、`project.tsx:478-483`）。只有 `VideoTaskFailed` 才清掉 taskId，超时或网络错误会保留，以便续跑。
- **错误映射**：`readApiErrorMessage` 递归解析 `msg/message/error/detail`、`{code,data}` 信封和 HTML 错误页，`statusMessage` 处理 401/403/429/502/503（`video.ts:345-419`、`audio.ts:107-157`）。同一段代码在三个文件里各复制了一份。
- **图片**：`services/api/image.ts:113-178` 做尺寸校验（16 的倍数、最长边 3840、比例 ≤3、像素区间），把比例换算成像素；`gpt-image*` 不发 `response_format`；返回体兼容 `data/images/results` 三种字段（:223）。参考图在提示词前加"参考图片编号：图片1、图片2…"（`i18n zh-CN:40`）。多参考图用 `image[]`，单张用 `image`（:809）。
- **多图槽位**：一个图片节点带 `images[]` 槽位，每个槽位有独立的 status 和 error，最先成功的槽位成为主图（`project.tsx:2398-2470`）。批量生成时每张单独请求（n=1）。
- **可复现重试**：图片节点保存 `generationType/model/size/quality/references`（`canvas-node-factory.ts:43`）。重试时用这份快照，而不是当前连线（`project.tsx:2768-2800`）。
- **model-plugin.ts**：用 `new Function` 执行用户脚本，并把 `apiKey` 直接注入（:113-160）。**不能借鉴**。但其中的 `poll(request, extract, {intervalMs, timeoutMs})` 抽象和各协议模板注释可以参考。
- **提示词输入**：`canvas-prompt-chip-input.tsx` 是 contentEditable 加不可编辑的 chip，处理了 IME、整块删除、按最长标签优先解析。它序列化成"图片1"这种标签，编号一变就失效；`canvas-config-composer.tsx` 序列化成 `@[node:id]`，更稳。
- **质量**：协议兼容细节扎实，但 `pages/canvas/project.tsx` 有 3476 行，生成、交互、持久化都堆在一起；没有费用确认，也没有"结果未知"状态。

## 2. 本地存储

- 所有项目序列化成**一个 JSON**，写进 IndexedDB（localForage），防抖 400 毫秒（`stores/canvas/use-canvas-store.ts:48-67`）。图片 Blob 放 `image_files`，视频和音频放 `media_files`；节点里只存 `storageKey`（`image:<nanoid>` / `video:` / `audio:`）和 `blob:` URL。
- **清理不是引用计数，而是标记-清除**：`image-storage.ts:243-269` 和 `file-storage.ts:54-67` 递归收集对象里的 `storageKey` 字段，把所有项目、素材、生成日志以及**撤销历史**都算作根（`project.tsx:300`），然后删除未被引用的 Blob。三处 `collectStorageKeys` 写法不一致：`app-sync.ts:339` 会把字符串也算进去，清理逻辑不会，所以 `metadata.references: ["image:…"]` 这类引用可能被误删。清理用 `setTimeout(0)` 异步执行，与刚上传、还没写进 state 的生成结果之间存在竞态。
- **缩略图**：`lib/image-thumbnail.ts` 生成 768px WebP 缩略图，单独存放，不导出也不同步。`pickImageSource` 按"显示尺寸×缩放×DPR"决定用缩略图还是原图。**值得借鉴**。
- **导出**：`lib/canvas/canvas-export.ts` 打出 ZIP，结构是 `projects.json`（app/version:3/projects[{project, files[{storageKey,path,mimeType,bytes}]}]）加 `projects/<id>/files/*`。导入时生成新 id。WebDAV 同步（`app-sync.ts:298-337`）按 `updatedAt` 合并，删除用墓碑记录 `deletedProjects`。
- 数据形状见 `docs/content/docs/development/canvas-data-structure.zh-CN.mdx`（部分过时）：`CanvasNodeData{id,type,title,position,width,height,metadata}`，`CanvasConnection{id,fromNodeId,toNodeId}`，`viewport{x,y,k}`。metadata 是一个扁平的大杂烩（`types/canvas.ts:47-88`）。

## 3. Agent

- `canvas-agent/` 是一个本地 Node 服务（只监听 127.0.0.1:17371，需要 token，token 允许放在 query 中），通过 `claude -p --allowedTools mcp__infinite-canvas__*`（`src/agent/claude.ts`）或 Codex app-server 驱动。MCP 工具（`src/server/mcp.ts`）转发 HTTP，网页再经 SSE 执行。
- **操作 schema**（`src/canvas/schemas.ts:48-57`）是一个可辨识联合：`add_node / update_node / delete_node / delete_connections / connect_nodes / set_viewport / select_nodes / run_generation`。高层工具（`canvas_create_text_nodes`、`canvas_create_generation_flow`）在服务端展开成 ops（`operations.ts`）：按 row/column 加 gap 排布；新节点放在最右侧节点之后 80px（`tools.ts nextCanvasX`）；生成流程固定为"文本节点 → 配置节点(+420px)，连线，配置节点 prompt 写成 `@[node:id]`"（:124-146）。前端 `lib/canvas/canvas-agent-ops.ts` 是一个**纯 reducer**，`applyCanvasAgentOps(snapshot, ops)` 一次性应用并留一份撤销快照（`use-agent-bridge.ts`）。`compactNode` 把超过 240 字的内容截断后再发给模型。
- **对"AI 拆分镜头并排版"的启发**：可以直接仿照"高层意图 → 确定性展开为 ops → 一次性应用、可整体撤销"的结构。让 LLM 只输出 `shots[{text, imagePrompt, videoPrompt, narration, seconds}]`，由我们的 Go 或前端代码确定性地生成卡片、连线和布局，不要让 LLM 自己算坐标。
- **不能照搬**：`run_generation` / `autoRun` 让 Agent 绕过任何确认直接触发付费生成；`update_node` 的 metadata 可以任意 patch；没有 schema 版本。

## 4. 插件

- `lib/canvas/node-registry.ts` 用 `Map<type, CanvasNodeDefinition>` 加版本号来触发重渲染。定义字段见 `types/canvas-plugin.ts:101-126`：`defaultSize`、`defaultMetadata`、`minimapColor`、`hasSourceHandle`、`keepAspectRatio`、`resource(node)→{kind,url|text}`、`Content`、`Panel`、`toolbar`、`useBuiltinPanel`。内置节点也注册在这里（`nodes/builtin-nodes.tsx`），但实际渲染仍走 `canvas-node.tsx` 里的 switch，属于半迁移状态。
- `plugin-loader.ts:11-21` 把远程 JS 转成 Blob URL 后 `import()`，与主页面同源、同权限；`use-plugin-host.tsx:53-68` 还给插件提供 `ai.generateImage/Video`。**安全上不可接受**。
- **结论**：即使没有第三方插件，注册表模式也值得借鉴。特别是 `resource(node)` 这个"可作为上游输入的资源"统一接口：脚本、图片、视频、音频、字幕卡都可以声明自己向下游输出什么，生成上下文与 @ 引用统一由它推导，避免到处写 switch。

## 5. 音频

- 只有 TTS：`services/api/audio.ts:23-67` 调用 `POST /audio/speech`，参数 `{model,input,voice,response_format,speed,instructions?}`。声音列表是 OpenAI 的 13 个（`lib/audio-generation.ts`）。格式有 mp3、wav、opus、aac、flac、pcm；速度限制在 0.25–4。Gemini 不支持。音频卡保存 `storageKey/durationMs/mimeType` 和生成参数（`buildAudioGenerationMetadata`）。
- 与视频的关系：音频只作为参考素材，以 `audio[]` 上传给视频接口；或者由视频接口的 `generate_audio` 自带声音。**没有**配乐生成，没有试听预设，也没有旁白与镜头的时长对齐。

## 6. 时间线、字幕、拼接与成片导出

**完全没有**。全仓搜索 ffmpeg、timeline、subtitle、srt、concat、分镜、字幕均无相关实现。导出只有工程 ZIP 和逐节点导出原文件。唯一可用来串联镜头的是 `lib/canvas/canvas-video-frame.ts`：从视频截取首帧、尾帧或当前帧生成图片卡并自动连线（`project.tsx:1812-1844`），可以拿上一镜的尾帧当下一镜的首帧。

## 7. 画布核心交互

- `components/canvas/infinite-canvas.tsx`：外层容器 `translate()+scale()`。滚轮以光标为中心缩放（:87-107，范围 0.05–5）；按住空格或 Ctrl 临时切换平移/选择；中键平移；平移时用 rAF 合帧；在原生 wheel 上 `passive:false` 阻止页面滚动；对 antd 弹层和 `data-canvas-no-zoom` 区域放行；网格用 CSS 背景加 `backgroundPosition` 偏移实现。
- **视口裁剪**：`project.tsx:690-724` 对节点按视口加 280px padding 做裁剪；对连线用三次贝塞尔控制点外包盒做裁剪。`CanvasNode` 用 `React.memo` 并配稳定的空数组引用（:126、:3045）。
- 拖拽时每帧 rAF 用 `setNodes` 重建整个数组（:1362-1392），节点很多时会有压力。框选是世界坐标矩形求交（:1404-1435）。
- **几何**：`lib/canvas/canvas-node-geometry.ts` 里有分组拖入（中心点判定）、连线方向归一（`normalizeConnection`：配置节点只能作为终点，组不能连），以及 `focusViewportForNode`（为上下浮层留空间并居中）。连线是水平 S 形贝塞尔，曲率 `max(|dx|*0.5,50)`。
- **撤销/重做**：快照式，在 state 变化后防抖 180 毫秒入栈，最多 50 步，拖拽期间暂停（`project.tsx:189-194`、`:489-520`、`:1150-1186`）。实现简单，但快照包含了聊天会话。
- **快捷键**（:1575-1668）：Ctrl+Z/Y/Shift+Z、A、G（分组）、C/V（含系统剪贴板中的图片和文字）、Delete、Esc。另有小地图 `canvas-mini-map.tsx`（点击或拖动定位）。

## 汇总表

| 类别 | 条目 | 路径 | 理由 |
|---|---|---|---|
| 可借鉴 | 中转视频冗余字段清单 | services/api/video.ts:149-191 | first_frame/last_frame/images/image[]/ratio/resolution_name 等，提高中转兼容率 |
| 可借鉴 | 视频结果解析与 JSON 伪成功检测 | video.ts:193-208,359,409 | 多字段 URL 兜底、/content 回退、200+JSON 错误 |
| 可借鉴 | 错误信息递归提取与 HTML 错误页识别 | video.ts:363-407 | 中转错误格式五花八门 |
| 可借鉴 | 图片尺寸校验、比例换算、gpt-image 不发 response_format | image.ts:113-178,737 | 请求前拦截非法参数，避免白花钱 |
| 可借鉴 | 参考图编号提示词前缀、遮罩/多角度/改写提示词模板 | i18n/locales/zh-CN.ts:40,284,300 | 现成中文模板 |
| 可借鉴 | 首/尾帧截取成新卡并连线 | lib/canvas/canvas-video-frame.ts | 镜头衔接 |
| 可借鉴 | 缩略图与按需选原图 | lib/image-thumbnail.ts | 大画布性能 |
| 可借鉴 | 视口裁剪、memo 稳定引用、rAF 合帧、光标中心缩放 | project.tsx:690-724, infinite-canvas.tsx | 性能与手感 |
| 可借鉴 | 生成参数快照用于可复现重试 | canvas-node-factory.ts:43, project.tsx:2768 | 重试不受后改连线影响 |
| 需改写 | 上游输入收集与 @[node:id] 显式引用 | canvas-node-generation.ts, canvas-resource-references.ts | 思路好，但需显式顺序字段与首/尾帧槽位，不能依赖连线顺序 |
| 需改写 | 节点注册表与 resource() 接口 | lib/canvas/node-registry.ts, types/canvas-plugin.ts | 只做内置注册，去掉动态加载 |
| 需改写 | Agent ops schema 与确定性展开 | canvas-agent/src/canvas/schemas.ts, operations.ts, lib/canvas/canvas-agent-ops.ts | 用于分镜排版；去掉 run_generation，加版本与校验 |
| 需改写 | 多图槽位独立状态 | project.tsx:2398-2470 | 并入 Go 任务队列状态 |
| 需改写 | chip 提示词输入 | canvas-config-composer.tsx | 序列化为 id 而非标签 |
| 需改写 | 标记-清除式孤儿清理 | image-storage.ts:243 | 改为 SQLite 引用表，统一收集规则，避开在途任务 |
| 需改写 | 导出 ZIP 结构、墓碑删除 | canvas-export.ts, app-sync.ts:298 | 形状可参考，实现需在 Go 侧 |
| 需改写 | 快照式撤销 | project.tsx:489-520,1150 | 排除会话与生成状态 |
| 不借鉴 | 前端直连 AI 与 localStorage 明文 Key | stores/use-config-store.ts, services/api/* | 违背 Key 只在后端 |
| 不借鉴 | new Function 用户脚本 | services/api/model-plugin.ts:113 | 任意代码可读 Key |
| 不借鉴 | 远程插件同源 import 与插件 AI 能力 | lib/canvas/plugin-loader.ts, use-plugin-host.tsx | 无沙箱，可直接花钱 |
| 不借鉴 | Agent 自动触发付费生成 | operations.ts:34,144 | 绕过费用确认 |
| 不借鉴 | 单 JSON 持久化全部项目 | use-canvas-store.ts:48 | 规模差，我们用 SQLite |
| 不借鉴 | 本地 Agent 服务与 query token | canvas-agent/src/server/http.ts:519-541 | 架构不同，token 会进日志 |
| 不借鉴 | 3476 行页面组件结构 | pages/canvas/project.tsx | 反面教材 |

## 风险与质量问题

1. 视频任务 id 在 POST 返回后才落盘，崩溃会丢任务；没有"结果未知"状态。5 分钟轮询上限对很多视频模型偏短。
2. `storeGeneratedVideo` 下载失败时只保存远程 URL，`storageKey` 为空，URL 过期后视频就丢了（video.ts:137-147）。
3. 三套 `collectStorageKeys` 规则不一致，加上清理与在途上传存在竞态，可能误删 Blob。
4. 参考顺序依赖连线插入顺序，首尾帧容易对调；参考图超过 2 张时静默切换到 reference 模式。
5. 错误处理代码在 image、video、audio 里复制了三份。
6. 测试很少：web 只有 3 个测试；业务主体没有测试。
7. 插件、脚本、Agent 三条路径都能在无确认的情况下花钱、读 Key。
8. 文档与代码有漂移（`inputOrder`、节点类型列表）。
