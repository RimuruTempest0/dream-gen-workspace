# 本机后续开发保留用户配置

用户要求：已在 Portable 0.3.0 配置好生图中转站和 LLM 供应商，后续开发版本继续使用，无需反复输入。

- 本工作区 `.local/profile-source.txt` 记录应沿用的应用目录；其中的 `data-location.txt` 优先于该目录下的 `data`。记录是本机状态，不提交 Git。
- 构建统一使用 `scripts/build.ps1 -Version '版本号'`。默认输出目录跟随版本号；ZIP 打包完成后，本机输出目录自动关联已有数据，并成为下次构建的数据位置来源。
- 现有连接、模型、能力验证和加密凭证由同一数据目录保留，不重新创建连接、不调用中转站、不自动恢复任务。验证时不要提交真实付费生成。
- 不要删除实际数据目录；先通过应用内“更改保存位置”迁移到独立目录。新旧程序共用数据，关闭旧版后再用新版。
- 发布 ZIP 不携带个人配置或目录指针。LLM 供应商和生图中转站的记录（名称、地址、模型）与 API Key 只保留在用户自己的测试目录（`release/ImageWorkbench-版本号` 经 `data-location.txt` 指向的数据目录）。`build.ps1` 打包后运行 `scripts/packcheck`：ZIP 只能包含程序、运行时、Agent 与说明文件；以只读方式读取本机连接，若在 ZIP 中发现任一连接地址、API Key（明文或加密文件）或连接名称，即删除 ZIP 并中止构建。检查只报告类型和文件，不输出具体值。连接名称常与普通词相同，只在本项目生成的文件中检查；运行时和 Claude Code 为原样复制并已校验签名或哈希的第三方文件，只检查地址与 Key。交付给此用户时，明确提供已关联数据的本机 EXE 路径；若只提供干净 ZIP，须覆盖原应用目录并保留数据。
- `.local/profile-backups` 中的初始快照只包含数据库及加密凭证，用于本机连接配置应急保留，并非包含图片和 Skills 文件的完整应用备份。后续修改以实际数据目录为准。
- 如果本地记录丢失，执行 `scripts/remember-profile.ps1 -ApplicationDirectory '已配置的程序目录'`。不要把 API Key 写进源码、项目记忆、说明、日志或公开压缩包。

## 画布线的单独记录（`-ProfileName`）

画布线（原来的本地分支 `canvas`，ADR 0006；2026-12-26 起已合并进 `main`，ADR 0012）的本机测试数据另记一份，本机构建不能接管默认的 `.local/profile-source.txt`。`scripts/build.ps1`、`scripts/remember-profile.ps1` 和 `scripts/local-profile.ps1` 里的函数都接受可选的 `-ProfileName`（只允许字母和数字）：

- 不带该参数：行为和原来完全一样，读写 `.local/profile-source.txt`。
- `-ProfileName canvas`：读写 `.local/profile-source-canvas.txt`，不动 `.local/profile-source.txt`。画布线的数据是 `.local/canvas-data`，本机输出目录（例如 `release\ImageWorkbench-0.9.20`）的 `data-location.txt` 指向它。
- 首次或记录丢失时：`scripts/remember-profile.ps1 -ApplicationDirectory 'D:\image_workplace\release\ImageWorkbench-0.9.20' -ProfileName canvas`。
- 构建：`scripts/build.ps1 -Version '0.9.0' -ProfileName canvas`。命名的记录不存在时构建报错，不会悄悄做出一个没有数据的版本；要干净包就加 `-NoLocalProfile`。
- 构建成功后，记录跟着新的本机输出目录走，和默认记录的规则相同。
- `scripts/test-local-profile.ps1` 覆盖了两种记录互不影响。

## 管理工具检查每一份记录（1.14.0 起）

管理工具打大众版和托管版的包时，对照 `.local\profile-source.txt` 和每一个 `.local\profile-source-<名字>.txt` 指向的连接，不只是默认那份。解析方法和上面的脚本一样（先看 `data-location.txt`，没有就是程序目录的 `data`），数据目录里要有 `app.db` 和 `secrets\`。

- 某份记录指向的程序目录或数据已经不在，构建停止并说出记录文件名。请用 `scripts/remember-profile.ps1` 改对（命名的记录加 `-ProfileName`），或在确认这份配置不再需要后删掉记录文件（只删记录文件，不删数据目录）。
- 移动、改名或删除本机构建目录之前，先想一下有没有记录指着它。
- 一份记录也没有时照常构建，构建记录里写明没有检查本机连接。
