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
- 已验证这个构建带有：字幕压进画面（`subtitles`、`ass`，libass/DirectWrite，片头标题与字幕共用 `sub.ass`，分别使用 `Title` 和 `Default` 样式）、`xfade`、`amix`、`sidechaincompress`、`loudnorm`、`alimiter`，以及 `h264_mf`（High profile `-profile:v 100`）、`aac` 编码器；没有 x264。字体按文字自动选系统字体（中文用微软雅黑、日文用 Yu Gothic、韩文用 Malgun Gothic、拉丁/越南语用 Segoe UI），并依赖 DirectWrite 回退。

## 实际随包的文件（0.9.3）

完整包的程序目录里有 `ffmpeg/` 文件夹，放五个文件：

- `ffmpeg/ffmpeg.exe`：压缩包里的 `bin/ffmpeg.exe`，原样复制，SHA-256 `f5b1839c0dd71bb78d690628c1a72adf169365f10402b8038430e3c759e42d4b`（上面写的是压缩包的指纹，这里是里面这个文件的指纹，两个都校验过）。
- `ffmpeg/LICENSE.txt`：压缩包里的 LGPL 第 3 版全文，原样复制。
- `ffmpeg/COPYING.GPLv3.txt`：LGPLv3 所引用的 GPL 第 3 版全文（由 `scripts/COPYING.GPLv3.txt` 复制）。
- `ffmpeg/THIRD-PARTY.txt`：从 `ffmpeg -buildconf` 整理的第三方库及各自许可证清单（由 `scripts/ffmpeg-third-party.txt` 复制）。
- `ffmpeg/来源说明.txt`：由 `scripts/ffmpeg-notice.txt` 复制而来，中英双语：构建名和提交（`autobuild-2026-11-24-12-41`，`n8.1.3-41-ga8029b6528`）、下载地址、两个指纹、这是 LGPL 构建且没有 GPL 部分、H.264 用 Windows 自带的编码器、源代码和构建脚本在哪里取得。

不带 `ffprobe.exe`、`ffplay.exe`、`doc/`、`presets/`。程序只通过命令行调用 `ffmpeg.exe`，不链接它。

- `scripts/build.ps1` 复制前核对 `.tools/ffmpeg/bin/ffmpeg.exe` 的 SHA-256（写死在脚本里），不符就中止构建；`scripts/packcheck` 的允许清单正好是这五个文件（`ffmpeg.exe` 按“供应商文件”处理，只查地址和密钥），多出任何别的文件，或 ZIP 里有本机连接的地址、密钥，就删除 ZIP。
- 一键更新包不含 `ffmpeg/`（更新包的顶层文件夹只有 `runtime` 和 `agent`，`internal/update` 不接受别的）；换 ffmpeg 版本要发完整包，并同时改 `scripts/build.ps1` 里的指纹和 `scripts/ffmpeg-notice.txt`。
- 程序找 ffmpeg 的顺序：程序目录的 `ffmpeg\ffmpeg.exe`；没有时看环境变量 `IW_FFMPEG`（开发、Go 测试和桌面 QA 指向 `.tools/ffmpeg/bin/ffmpeg.exe`）。都没有时，成片卡片直接提示并禁用“拼成片”。
- 里程碑 5（管理工具 `1.13.0`，ADR 0008）已将 `"ffmpeg"` 纳入 `internal/admin/package.go` 的 `programEntries`，完整包与托管版交付包现均随包携带上述 5 个 `ffmpeg/` 文件并通过 `packcheck`；一键更新包保持轻量不含 `ffmpeg/`。

## 对外分发前清单

面向外部发布任何包含 `ffmpeg/` 的完整包前，提供方需在本机或内部归档确认以下全部材料齐备：

1. **二进制原始压缩包归档**：保存 BtbN `autobuild-2026-11-24-12-41` 的 `ffmpeg-n8.1.3-41-ga8029b6528-win64-lgpl-8.1.zip`（SHA-256 `2201df4d6cbdcbbda9e612645605735821bb4cd0b120a9683f970c4c4e2de8e4`）。
2. **FFmpeg 对应源码归档**：保存 FFmpeg 上游 git 提交 `a8029b6528`（`n8.1.3` 之后第 41 个提交）的完整源码包，满足 LGPLv3 第 4 条索取源码时的交付义务。
3. **BtbN 构建脚本归档**：保存 `BtbN/FFmpeg-Builds` 仓库与 `autobuild-2026-11-24-12-41` 对应的构建脚本提交（连同所拉取第三方库配方）。2026-12-26 补充：这个提交是 `b9ebe81995b58cd4e3177a6c0ad5dc2392f7f7fd`。
4. **随包许可证文件核对**：确认发布包 `ffmpeg/` 目录同时包含 `LICENSE.txt`（LGPLv3）、`COPYING.GPLv3.txt`（GPLv3）、`THIRD-PARTY.txt`（`ffmpeg -buildconf` 第三方库清单）和 `来源说明.txt`。

## 2026-12-26 修订：成片组件由程序下载

0.9.x 要发给只会用一键更新的 0.8.x 顾客（ADR 0012）。更新包照旧不含 `ffmpeg/`，程序在没有 ffmpeg 时自己下载。

**组件**

- 文件名 `ImageWorkbench-ffmpeg-n8.1.3-41-r1.zip`，55,758,092 字节，SHA-256 `f5a3bf108cc39ca348620819b822d5e175fbb57395630ab5504b5e991df76773`。里面正好是上面那五个文件，路径是 `ffmpeg/<文件名>`。
- `scripts\make-ffmpeg-component.ps1` 从 `.tools\ffmpeg\bin\ffmpeg.exe`（指纹取 `build.ps1` 里写死的那个）和四个文本文件做出它，条目顺序和时间固定。默认输出到 `.tools\ffmpeg-component\`，不进 `release\`、任何包和 git。
- 文件名、大小、指纹和 `ffmpeg.exe` 的指纹写在 `internal/ffmpegpack`，程序只安装与之一致的文件。组件里任何一个字节变了（包括四个文本文件）都要换文件名：已经发出去的程序仍按旧文件名和旧指纹下载。

**下载和安装**

- 下载地址是编译进程序的更新地址把 `update.json` 换成组件文件名；没有更新地址的构建不提供下载。只走 https（测试时允许本机回环的 http），大小、SHA-256、五个条目和 `ffmpeg.exe` 指纹全部相符才解包到程序目录的 `ffmpeg\`，不用重启。
- 由此，上面“都没有时，成片卡片直接提示并禁用拼成片”改为：成片卡片给出原因和下载按钮；点“一键做成视频”时缺组件就先要求下载，什么都不发。
- 换 ffmpeg 版本时，除了发完整包、改 `build.ps1` 的指纹和 `scripts/ffmpeg-notice.txt`，还要改组件的文件名和 `internal/ffmpegpack` 里的大小与指纹。

**来源说明和源代码**

- `scripts/ffmpeg-notice.txt` 改写过（`b384a34`）：组件可能是随完整包附带，也可能是下载来的；BtbN 已经撤下了那个每日构建的发布页面，原始压缩包现在只有提供方 `.tools\ffmpeg-dl\` 里的这一份，不要删，另存一处。
- 说明里告诉读者：两份源代码压缩包和可下载的组件在同一个发布页面上，名字是 `ffmpeg-n8.1.3-41-ga8029b6528-source.tar.gz` 和 `FFmpeg-Builds-b9ebe81995-source.tar.gz`。它们必须和组件一起放在 `creative` Release 上；缺任何一个，管理工具 1.14.0 拒绝上传 0.9.20 起的版本（只核对文件名和组件大小）。两个压缩包 2026-12-26 已取回，存在 `.tools\ffmpeg-dl\source\`（FFmpeg 源码 16,924,184 字节，SHA-256 `ce3fa044e0dd97ac7a2e7af710056daa850464ec11bdf804a8033c5eae1ec706`；构建脚本 119,514 字节，SHA-256 `2022c4b4be16778f41fbb53beef258a9551a2a9f74d6fd4504947998b386533a`），“对外分发前清单”的第 2、3 项到此齐备。
- 上传组件就是对外分发 ffmpeg，上面的“对外分发前清单”在第一次上传之前就要过一遍。取得和上传的步骤见 `docs/release-github.md`。
