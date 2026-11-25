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
