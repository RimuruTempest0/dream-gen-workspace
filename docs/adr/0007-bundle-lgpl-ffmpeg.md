# 拼成片用随包的 LGPL 版 ffmpeg

2026-11-25，已采纳。

拼成片需要把片段、配音、字幕和背景音乐合成一个视频，只能靠 ffmpeg 这样的工具。我们决定程序随包附带 ffmpeg 的 **LGPL 构建**：来源是 GitHub 上 BtbN/FFmpeg-Builds 的固定版本 `win64-lgpl` 包，下载后校验文件指纹再放进构建。H.264 编码用 Windows 自带的编码器（`h264_mf`），不用 x264。打包检查（`scripts/packcheck`）的允许清单同步加入 ffmpeg 和它的许可证文件。

## 为什么

- 托管版是提供方分发给顾客的程序。GPL 构建（含 x264）分发时要随附或提供 ffmpeg 源码，义务更重；LGPL 构建只要把 ffmpeg 作为独立程序调用、附上许可证和来源说明。
- `h264_mf` 调用 Windows 11 自带的编码器，不需要 GPL 组件；画质略逊于 x264，对平台发布的短视频够用。
- 固定版本加指纹校验：构建可复现，也避免下载到被篡改的文件。

## 后果

- 选定的构建：`autobuild-2026-11-24-12-41` 里的 `ffmpeg-n8.1.3-41-ga8029b6528-win64-lgpl-8.1.zip`（170,934,569 字节，SHA-256 `2201df4d6cbdcbbda9e612645605735821bb4cd0b120a9683f970c4c4e2de8e4`，与该 Release 的 checksums.sha256 一致）。
- 这个静态构建里 `ffmpeg.exe` 和 `ffprobe.exe` 各约 128MB。只随包带 `ffmpeg.exe` 时完整包增大约 128MB（压缩前）；更新包只含变化的文件，ffmpeg 不变时不会变大。
- 已验证这个构建带有：字幕压进画面（`subtitles`、`ass`，libass）、`drawtext`、`xfade`、`amix`、`sidechaincompress`、`loudnorm`，以及 `h264_mf`、`aac` 编码器；没有 x264。中文字体用系统自带的微软雅黑。

## 实际随包的文件（0.9.3）

完整包的程序目录里有 `ffmpeg/` 文件夹，只放三个文件：

- `ffmpeg/ffmpeg.exe`：压缩包里的 `bin/ffmpeg.exe`，原样复制，SHA-256 `f5b1839c0dd71bb78d690628c1a72adf169365f10402b8038430e3c759e42d4b`（上面写的是压缩包的指纹，这里是里面这个文件的指纹，两个都校验过）。
- `ffmpeg/LICENSE.txt`：压缩包里的 LGPL 第 3 版全文，原样复制。
- `ffmpeg/来源说明.txt`：由 `scripts/ffmpeg-notice.txt` 复制而来，中英双语：构建名和提交（`autobuild-2026-11-24-12-41`，`n8.1.3-41-ga8029b6528`）、下载地址、两个指纹、这是 LGPL 构建且没有 GPL 部分、H.264 用 Windows 自带的编码器、源代码和构建脚本在哪里取得。

不带 `ffprobe.exe`、`ffplay.exe`、`doc/`、`presets/`。程序只通过命令行调用 `ffmpeg.exe`，不链接它。

- `scripts/build.ps1` 复制前核对 `.tools/ffmpeg/bin/ffmpeg.exe` 的 SHA-256（写死在脚本里），不符就中止构建；`scripts/packcheck` 的允许清单正好是这三个文件（`ffmpeg.exe` 按“供应商文件”处理，只查地址和密钥），多出任何别的文件，或 ZIP 里有本机连接的地址、密钥，就删除 ZIP。
- 一键更新包不含 `ffmpeg/`（更新包的顶层文件夹只有 `runtime` 和 `agent`，`internal/update` 不接受别的）；换 ffmpeg 版本要发完整包，并同时改 `scripts/build.ps1` 里的指纹和 `scripts/ffmpeg-notice.txt`。
- 程序找 ffmpeg 的顺序：程序目录的 `ffmpeg\ffmpeg.exe`；没有时看环境变量 `IW_FFMPEG`（开发、Go 测试和桌面 QA 指向 `.tools/ffmpeg/bin/ffmpeg.exe`）。都没有时，拼成片的按钮提示用完整包覆盖程序目录。
- 待办：管理工具打客户包用的文件清单（`internal/admin/package.go` 的 `programEntries`）还没有加 `ffmpeg`，托管版的客户包因此暂时没有 ffmpeg；托管版视频线路在里程碑 5 才用到，到时一起加。
