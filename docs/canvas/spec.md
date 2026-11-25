# 画布规格（画布线 0.9.x）

本文件汇总 2026-11-24～25 设计问答定下的决定，是画布线开发的依据。用词以 `GLOSSARY.md` 的“画布”一节为准；分支、版本和管理工具见 `docs/adr/0006-canvas-line-on-local-branch.md`；ffmpeg 见 `docs/adr/0007-bundle-lgpl-ffmpeg.md`；调研和实测见本目录其他文件。

## 开发约束

- 只在本地分支 `canvas` 上提交，**绝不推送**（本机 pre-push 钩子会拦）。不合并回 `main`。
- 每轮开始先把最新 `main` 合并进来（单向）。
- 程序版本 0.9.x；管理工具在本线从 1.13.0 起。版本号要改的地方见项目记忆的“每轮新版本”规则（build.ps1 默认值、wails.json、frontend/package.json、App.tsx 兜底、`internal/core/version.go`），并在 `docs/CHANGELOG.md` 加段落，更新 README 和使用说明。
- 本机测试数据只用 `.local/canvas-data`；画布构建不能接管 `main` 构建用的 `.local/profile-source.txt`。
- 不为了验证而调用真实付费生成，除非是本规格里明确的实测；实测花费记在 `.local/canvas-data/probe/ledger.jsonl`，每天上限 ¥20。
- 自动化测试和桌面 QA 一律用隔离数据（现有 `scripts/desktop-qa.ps1`）。
- 面向顾客的文字支持全部五种界面语言；遵守 `PRODUCT.md`、`UX-CONTRACT.md`、`DESIGN.md`；明暗两种外观都要好看。
- 自建，不移植无限画布的代码；借鉴点见 `research-infinite-canvas.md`，借用了思路的文件不需要声明，直接搬运代码片段的文件要在文件头注明出处和 MIT 许可。
- Key 只在 Go 端；前端不直接调用任何 AI 服务。

## 产品决定

- **入口**：侧栏一级页面“画布”，主要面向个人创作者和小店主；现有页面不变。
- **画布列表**：新建、改名、删除。新建画布时自动建一个同名项目，画布里生成的图进“作品与素材”的这个项目。删除画布只删画布本身（应用内确认），图留在作品里，片段和成片文件留在数据目录。
- **卡片**（第一版）：文字稿、图片、片段，加上成片需要的配音、字幕、背景音乐。连线表示“作为参考图 / 角色图”。不做蒙版、放大、拆图、Agent 对话、插件。
- **文字稿就是旁白**：顾客写或粘贴；AI（AI 模型连接）只把它切成镜头，不改一个字；每个镜头另由 AI 写画面说明（顾客可改）。
- **镜头**：每个镜头的旁白念出来不超过模型支持的最长时长（H3 为 15 秒），超过就再拆。
- **参考图与角色图**：H3 不支持首尾帧，镜头挑中的图作为片段的参考图；角色图在所有镜头里都带上；上一片段的最后一帧可以截下来作为下一个镜头的参考图。每个镜头默认先出 2 张图供挑选。
- **声音（方案 A）**：H3 原生声音直接念旁白，不另外配音（前提是提供方试听认可；不认可则改方案 B：配音服务 + 片段静音）。片段时长按旁白字数估算，在 3–15 秒之间取。
- **字幕**：片段的提示词里明确要求画面不出现字幕和任何文字，并传 `negative_prompt`（实测第 8 条有效；`h3-nosub` 去不掉字幕，不用）；拼成片时由我们统一压字幕（白字黑边、底部、微软雅黑，一种样式），按标点断句、按字数分配时间；另导出 `.srt`。
- **成片**：片段 + 旁白声音 + 字幕 + 背景音乐（只支持导入本机文件或不要；有旁白时自动压低）+ 转场（硬切或淡入淡出）+ 片头标题（压在第一个片段开头 2 秒，淡入淡出，不填就没有）。mp4（H.264 `h264_mf` + AAC），30 帧，分辨率跟片段。不做片尾、贴纸、特效、画中画、多轨。
- **画面比例**：开始时选定，默认 9:16，所有图和片段都用它。
- **费用确认**：分三步——拆镜头（AI 模型）、出图（写明张数）、生成片段（写明总秒数和估计花费）。拼成片在本机，不确认。
- **视频请求的结果未知**：测试阶段**自动重发，最多 2 次**（提供方 2026-11-25 决定，为了使用体验；可能重复扣费，界面和日志要如实标出）。参考图一律先压成约 100KB 的 JPEG 再发（实测 3MB 时连接被断开且照样扣费）。
- **等待**：几个镜头的片段同时提交，画布上显示“已等待 X 分钟”，不显示百分比；重启后继续查询未完成的任务。
- **托管版**：纳入范围。授权文件加视频线路和按视频秒数的试用额度；0.9 程序能读，管理工具（本线 1.13.0 起）能签发；测试用复制的台账。

## 视频服务：TOKEN 源头 H3（已实测，见 `h3-probe-2026-11-25.md`）

- `POST /v1/videos`（JSON）→ `{id,status:"queued"}`；`GET /v1/videos/{id}` 查询，状态 queued / processing / completed / failed；`GET /v1/videos/{id}/content` 下载 mp4。没有任务列表接口。
- 字段：`model`、`prompt`、`seconds`（3–15）、`resolution`（`480p` 等）、`ratio`（`9:16` 等）；参考图放 `extra.reference_images: [{url: <data URI>, role: "reference_image"}]`，最多 9 张；参考音频放 `extra.reference_audios: [{url}]`（仅 audio 线路）。`input_reference` 会被当成首帧而拒绝。`generate_audio` 被忽略。
- 测试用 `480p`；默认 768P 待看画质后定。默认线路 `h3-enhanced-fast`（`h3-turbo` 作便宜的草稿档，待试听后定）。

## 里程碑

1. **0.9.0**：图片按地址加载 + 中档预览图 + 带图片卡片的画布（本文件下一节）。
2. 文字稿、镜头、画面说明（AI 拆镜头，三步确认的第一步）。
3. 视频服务连接 + 片段（同时提交、结果未知自动重发两次、重启续查）。
4. 声音、字幕、背景音乐、转场、片头标题、成片（ffmpeg 随包）。到这里才算“能做出完整视频”。
5. 托管版的视频线路和额度（程序 + 管理工具）。

## 里程碑 1（0.9.0）范围

**图片按地址加载**
- Wails AssetServer 加一个 Handler，按素材 ID 提供图片：`/media/<assetID>?size=thumb|preview|full`。只认数据库里存在的素材，且只提供本程序写入的图片文件：第一级目录必须是 `images/`、`references/`（原图）、`thumbnails/`（缩略图），文件名只含字母、数字、`-`、`_`，扩展名是 png/jpg/jpeg/webp；指向 `app.db`、`secrets/` 等其他文件的记录一律 404（恢复备份时同样拒绝这样的记录）。未知 ID 返回 404；带长缓存头（素材不会变）。恢复备份和更改数据位置时，进行中的请求和预览任务先结束，之后的请求在新目录重新开始。
- 前端显示图片的组件（`ui.tsx` 里经 `ReadAsset` 读 base64 的地方）改用 `<img src="/media/...">`，`decoding="async"`、`loading="lazy"`。导出等仍需原始数据的地方可以继续用现有绑定。

**中档预览图**
- 新增一档长边约 1024px 的 JPEG（质量约 85），首次被请求时生成并缓存在数据目录的 `previews/`；老素材同样按需生成。320px 缩略图保持不变。
- JPEG 的 EXIF 方向（Orientation）在生成预览图和新缩略图时按浏览器显示原图的方向转正。大图（长边超过 3 倍目标）先用快速缩放缩到 2 倍目标再精细缩放；超过 6400 万像素的图不解码（404），解码失败的素材在数据目录变更前不再重试。
- 预览图的地址带档位版本（`&v=1`，前端 `mediaURL` 与 `internal/core/media.go` 的 `previewVersion` 同步），ETag 也带版本；以后改预览的尺寸或质量就加一，已缓存的客户端会取新图。
- 备份、迁移数据位置时把 `previews/` 当作可再生成的缓存（不必备份）。

**画布数据（Go 端）**
- 新对象类型 `canvas`：`{id, name, projectID, ratio, viewport{x,y,k}, cards[{id, kind:"image", x, y, w, h, assetID}], links[{id, from, to, role}], revision, createdAt, updatedAt}`。
- 绑定：`ListCanvases`、`GetCanvas`、`CreateCanvas(name)`（同时建同名项目）、`RenameCanvas`、`SaveCanvas`（整份保存，带 revision，revision 不符时拒绝）、`DeleteCanvas`（只删画布）。
- **版本冲突的约定**：`SaveCanvas` 遇到 revision 不符，返回的错误文字以 `[canvas-conflict] ` 开头（Wails 只把错误文字传给前端；标记之后是界面语言的说明，标记本身不变；前端用 `api.ts` 的 `isCanvasConflict` 判断）。页面认出这个标记后调用 `GetCanvas` 取最新版本，再决定怎么合并或提示，不从错误里取文档。`RenameCanvas` 不改 revision。
- **连线的 `role`**：现在只接受 `reference`（参考图）和 `character`（角色图）两个值，其他值在 `SaveCanvas` 时被拒绝（`canvas.link.role`）。以后有新用途时再扩充这个清单。
- 列表按 `updatedAt` 新的在前；时间相同时按 `createdAt` 新的在前，再按 id，顺序固定。

**画布页面（前端）**
- 侧栏新增“画布”；`/canvas` 列表页，`/canvas/:id` 编辑页。
- 视口：以光标为中心滚轮缩放（约 0.1–4 倍）；按住空格或鼠标中键拖动画布；整层一个 transform，拖动时用 rAF 合帧；只渲染视口附近的卡片。
- 图片卡片：从作品里挑（复用现有素材列表分页）、导入本机图片（现有导入绑定）；拖动、多选（Shift 点选或框选）、按 Delete 删除卡片（不删素材）、保持比例缩放。按屏幕上的大小 × 设备像素比挑缩略图 / 预览图 / 原图。
- 撤销 / 重做（快照，最多 50 步，拖动结束才入栈），Ctrl+Z / Ctrl+Y。
- 保存：改动后防抖保存；切走页面或关闭前保存。
- 第一版不在画布上生成图（里程碑 2 起）。

**构建**
- `scripts/build.ps1` 支持画布线自己的数据位置记录（例如 `-ProfileName canvas` 读写 `.local/profile-source-canvas.txt`），使 0.9.0 的本机输出关联 `.local/canvas-data`，而 `.local/profile-source.txt` 不变。改完运行 `scripts/test-local-profile.ps1`。
- 版本 0.9.0；CHANGELOG、README、使用说明同步。

**验收**
- Go 测试：Handler（未知 ID、越界路径、三种尺寸、缓存头）、预览图生成、画布增删改和 revision 冲突。
- 前端 `tsc -b` 通过；Playwright 桌面 QA 覆盖：新建画布、从作品加图、拖动、缩放、撤销、删除卡片、重开后位置还在。
- 画布上放 100 张图时拖动和缩放不卡（在 QA 数据里造图验证，记录方法和结果）。
