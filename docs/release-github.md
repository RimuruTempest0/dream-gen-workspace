# 用 GitHub 发布在线更新

大众版的一键更新用公开的源码仓库 **[RimuruTempest0/dream-gen-workspace](https://github.com/RimuruTempest0/dream-gen-workspace)** 的 Releases 托管 `update.json` 和程序更新包（2026-11-12 用户决定：不另建发布仓库，源码仓库已改名并设为公开）。

> 电商版已于 2026-11-20 停掉（`docs/adr/0005-retire-ecommerce-line.md`），它的发布流程（每版一个 `v<版本>` 的 Latest Release、管理工具里的“发布程序更新”）不再使用。现在只有下面的大众版发布。

签名密钥只在管理工具里，**绝不上传**。`update.json` 用它签名，软件只认这个签名，所以别人即使能在你的仓库旁边放文件，也伪造不了更新。`release/` 目录被 `.gitignore` 排除，不会随源码推送，推送前仍要用 `git status` 确认没有误加交付包或数据。

GitHub 会把下载地址跳转到它的文件服务器（另一个域名）。软件会跟随跳转（不允许从 https 跳到 http），信任只来自 `update.json` 的签名和更新包的 SHA-256、大小，跟域名无关。

## 绝不能上传的文件

- `release/customers/` 下的任何**托管版交付包**（`ImageWorkbench-<顾客>-<版本>.zip`）和任何 `customer.dat`：里面有这位顾客的线路和（混淆的）上游 Key、激活校验值。
- `release/ImageWorkbench-portable-x64-*.zip` 和 `*-update.zip`（本机 `build.ps1` 直接产出的包）：这是没有产品线标记和签名公钥的开发版。只发布管理工具“发布大众版”生成的更新包。
- `release/ImageWorkbench-*/` 文件夹、`data/`、`data-location.txt`、`.local/`、任何 `app.db` 或 `secrets/`。
- 签名密钥及其备份文件、管理工具（`release/admin/`）及其数据目录。
- 本机的私有资料：`.local/`、`.tools/`、`ledger.json` 等管理工具文件（这些都在 `.gitignore` 或仓库之外，推送前确认没有被强制加入）。`.tools/` 里只有成片组件那一个 ZIP 要传到 Release（见下面）。

## 大众版（0.7.32 起，管理工具 1.6.0 起）

大众版的更新包公开、完整包不公开。它分开源版和托管版（0.7.34 起，见 `docs/adr/0003-hosted-edition-same-program.md`），两者是同一个程序、共用下面这一个更新发布位；托管版顾客的授权文件永远不上传。清单格式和固定发布位的取舍见 `docs/adr/0001-creative-line-updates.md`。

### 一次性准备

在仓库的 Releases 里有一个标签为 `creative` 的 Release，标记为 **Pre-release**。大众版软件固定读：

`https://github.com/RimuruTempest0/dream-gen-workspace/releases/download/creative/update.json`

这个地址、标签名和产品线名都写进了发出去的程序，**不能改**；改了之后已装出去的大众版收不到更新，只能再发完整包。

### 0.9.20 起：Release 上先放好成片组件和两份源代码

一键更新带不进 ffmpeg，0.9.20 起的程序在需要时从 `creative` Release 下载成片组件（`docs/adr/0007-bundle-lgpl-ffmpeg.md`）。下面三个附件要在发布 `update.json` 之前就在 Release 上，**文件名一个字不改**：

| 附件 | 是什么、怎么得到 |
|---|---|
| `ImageWorkbench-ffmpeg-n8.1.3-41-r1.zip` | 成片组件，55,758,092 字节，SHA-256 `f5a3bf108cc39ca348620819b822d5e175fbb57395630ab5504b5e991df76773`。在源码目录运行 `powershell -ExecutionPolicy Bypass -File scripts\make-ffmpeg-component.ps1`（要有 `.tools\ffmpeg`），生成在 `.tools\ffmpeg-component\`。脚本打印的大小和指纹要和这里一致；脚本提示“numbers differ”时不要上传 |
| `ffmpeg-n8.1.3-41-ga8029b6528-source.tar.gz` | FFmpeg 提交 `a8029b6528fecbcb5d99b331cfc76e6467b9bc77` 的源码，16,924,184 字节，SHA-256 `ce3fa044e0dd97ac7a2e7af710056daa850464ec11bdf804a8033c5eae1ec706`。2026-12-26 已从 `https://github.com/FFmpeg/FFmpeg/archive/a8029b6528fecbcb5d99b331cfc76e6467b9bc77.tar.gz` 取回并改成左边的名字，存在 `.tools\ffmpeg-dl\source\` |
| `FFmpeg-Builds-b9ebe81995-source.tar.gz` | BtbN/FFmpeg-Builds 提交 `b9ebe81995b58cd4e3177a6c0ad5dc2392f7f7fd` 的构建脚本，119,514 字节，SHA-256 `2022c4b4be16778f41fbb53beef258a9551a2a9f74d6fd4504947998b386533a`。2026-12-26 已从 `https://github.com/BtbN/FFmpeg-Builds/archive/b9ebe81995b58cd4e3177a6c0ad5dc2392f7f7fd.tar.gz` 取回并改成左边的名字，存在 `.tools\ffmpeg-dl\source\` |

- 上传组件就是对外分发 ffmpeg：第一次上传前过一遍 ADR 0007 的“对外分发前清单”。
- 三个文件各在本机另存一份，不要靠以后重新生成或重新下载：GitHub 的源码压缩包是下载时现打的，再下一次字节可能不同，上传的就用 `.tools\ffmpeg-dl\source\` 里这两份（旁边的 `checksums.sha256` 记着指纹）。`.tools\ffmpeg-dl\` 里的 ffmpeg 原始压缩包网上已经下不到了，也要另存。
- 上传：在网页上编辑 `creative` Release 添加附件；或运行 `gh release upload creative <文件> --repo RimuruTempest0/dream-gen-workspace`。保持 Pre-release。
- 已经上传过的组件附件不删、不覆盖成别的内容：发出去的程序按旧文件名和旧指纹下载。组件里任何一个字节要改，就换文件名并发新版本。

### 第一次用管理工具 1.14.0 之前

下面几步按顺序做，顺序不能换：

1. 关掉管理工具，把台账文件夹 `%LOCALAPPDATA%\ImageWorkbenchAdmin` 整个复制一份。1.14.0 保存过以后，不要再用 1.12.x 打开这份台账：它不认识视频字段，保存时会丢掉（读代码得出，没有实际试过）。
2. 把 `release\creative\0.8.3\upload` 这个文件夹复制一份到别处。它是现在发布位上那份 `update.json` 的本机原件，出问题时要靠它（见“没有分批发布，也不能降级”）；管理工具重新构建同一个版本时会把它删掉重做，重做出来的和 Release 上的更新包对不上。
3. 先让本地 `main` 是要发布的版本：0.9.20 合并进 GitHub 的 `main` 之后，在源码目录运行 `git fetch origin main:main`（本地 `main` 没有被检出时可以直接这样更新）。**没做这一步之前不要点“构建大众版”**：管理工具构建的是本地 `main`，它 2026-12-26 时还停在 0.8.3，那样点下去重做的是 0.8.3。
4. 用要发布的代码运行 `scripts\build-admin.ps1`，打开 `release\admin\ImageWorkbenchAdmin.exe`，左下角应显示 1.14.0，“发布大众版”页“将要构建的代码”应显示 0.9.20。
5. 打包检查现在对照源码目录里每一份本机配置记录（`.local\profile-source*.txt`），记录指向的程序或数据不在了就停止构建。这是第一次检查画布线那一份，**在发布日之前先构建一次 0.9.20**（构建不会上传任何东西）。
6. 0.9.0 到 0.9.19 是画布线的本机测试版，从来不是给顾客的：管理工具 1.14.0 拒绝构建、打交付包和上传这些版本，页面上写明原因。本地 `main` 停在其中某一版时，先把它更新到 0.9.20 或更高；不要用旧的管理工具（1.12.x、1.13.0）构建或上传，它们没有这条限制。

### 每次发布

1. 要发布的改动全部提交到 `main` 分支（2026-11-20 前叫 `creative-concepts`），`wails.json` 里是要发布的版本号。管理工具构建的是**这台电脑上的本地 `main` 分支**：改动是在 GitHub 上合并的话，先把本地 `main` 更新到同一个提交。源码目录当时在哪个分支都可以（管理工具 1.7.0 起在自己的构建目录里构建，见 `docs/adr/0002-build-folders-per-product-line.md`）。
2. 更新说明要**短、只用纯文字**。管理工具取 `docs/CHANGELOG.md` 这一版标题下到第一个 `###` 为止的内容作为建议（只去掉 `**`）。旧版本程序里的更新对话框很窄（一行约 22 个汉字），反引号等标记原样显示；说明太长时，侧栏对话框里的“立即更新”按钮会被挤出视野。中文不超过 8 行、约 260 个字；英文从同一条记录的“英文更新说明”复制，约 700 个字符以内。
3. 演练：用真实的旧版本程序走一遍它自己的一键更新。

   ```powershell
   powershell -ExecutionPolicy Bypass -File D:\image_workplace\.scratch\release-0.9.20\rehearsal\rehearse.ps1 -Scenario all -NewRef main -NotesEn <英文说明的 UTF-8 文件>
   ```

   这套演练工具**还不在仓库里**，只在提供方这台电脑的 `.scratch` 下，用法见同目录的 `README.md`。它用一次性的测试密钥和本机的发布位，不碰真实密钥和 Release；五种情形约 4–5 分钟，退出码 0 为通过，报告和截图在 `runs\` 下。它不检查从真实地址下载。
4. 管理工具 → 发布大众版：核对“将要构建的代码”里的版本号和提交，改好更新说明，点“构建大众版”。页面提示有未提交的改动时，那些改动不会进这次的包。构建记录里应写明对照了哪几份本机配置的连接。
5. 上传之前提供方再确认一次：一上传，所有大众版顾客同时收到。构建完成后，在同一页的表格里点这一版的“上传到 GitHub”（管理工具 1.11.0 起）。确认框列出要传的两个文件、目标 Release 和 Release 上现在的版本，点“上传”。管理工具会：
   - 0.9.20 起的版本先核对成片组件（文件名和大小）和两个源代码压缩包都在 Release 上，缺哪个说哪个，不上传（三个文件都核对名字和大小，不比较内容）；
   - 先确认 `creative` Release 仍是 Pre-release、不是 Latest，否则拒绝；
   - 拒绝用旧版本替换 Release 上更新的版本；
   - 确认两个文件和构建时签名的一致（被改动过就拒绝，请重新构建）；
   - 先传更新包，再替换 `update.json`；
   - 从公开地址把两个文件读回来，和本机的逐字节比较，一致才记为“已上传”。
   这一步用的是本机已登录的 GitHub CLI（`gh`）。没有安装或没有登录时，管理工具会说明；在命令行运行 `gh auth login` 登录一次即可。
6. 也可以照旧手工上传：点“要上传的两个文件”打开 `release/creative/<版本>/upload/`，点“打开 creative Release”，在网页上编辑这个 Release，先上传 `ImageWorkbench-update-<版本>.zip`，再删除原来的 `update.json`、上传新的，保存。**保持 Pre-release，不要勾选 “Set as the latest release”。** 手工上传没有成片组件的检查，要自己确认三个附件都在。
7. 在一台装着旧版大众版的电脑上点“检查更新”，确认能看到新版本并更新成功。再在画布的成片卡片上点“下载成片组件”并拼一次成片：从真实发布位下载只能在这里检查到。
8. 上一版的更新包先留着。软件只读 `update.json` 指向的那一个，更早的可以删。

顺序很重要：先有成片组件和源代码，再有更新包，最后换清单。反过来的话，中间那段时间检查更新或下载组件的顾客会失败。

### 要做视频的托管版顾客

顺序是**先更新程序，再给新的授权文件**：0.8.x 的程序不接受带视频线路的授权文件（格式 4）。

1. 发布更新，顾客一键更新。
2. 在管理工具里给这位顾客分配视频线路（顾客页“自动分配视频线路”）。**还在试用的老顾客，先把“试用片段数”改成大于 0 并保存**：管理工具 1.13.0 之前建的顾客没有这个数，读出来是 0，0 表示试用期不能生成视频，授权文件发过去他一个片段也做不了。然后点“只生成授权文件”。顾客的程序要已是 0.9.4 或更高，管理工具会先问一次。
3. 把新的 `customer.dat` 发给顾客，他在“系统 → 连接 → 托管版授权”导入。授权文件永远不放到 Release 上。

### 没有分批发布，也不能降级

- 发布位只有一条更新清单，上传后所有大众版顾客同时收到；程序只接受比自己新的版本。
- 发出去的版本有问题时：改好以后发一个**版本号更高**的版本。这是让已经更新的顾客离开问题版本的唯一办法。
- 来不及修时，在网页上做两件事：**从 Release 删除有问题那一版的更新包**，再手工把上一版的 `update.json` 传回去（在本机 `release\creative\<上一版>\upload\` 里，它指向的更新包要还在 Release 上）。只换清单不够：已经看到新版本提示的程序把那份清单记在内存里，点“立即更新”时不会再检查一次，更新包还在就照样装上；删掉更新包后它下载失败，旧程序照常运行。这**只能阻止继续扩散**：已经更新的顾客不会退回。管理工具不会替你做这一步。
- 个别顾客要手工退回：关掉软件，把程序目录 `.update\backup-时间` 里的旧文件放回原处；需要时再按《使用说明》把更新前的数据副本放回。演练里这样退回 0.8.3 能启动、数据没有丢（票 R 的交接记录）。只要清单还指向新版本，它会再次提示更新。程序只保留最近一次更新前的文件：再更新一次（例如 0.9.20 到 0.9.21）以后，`.update` 里就没有 0.8.x 的程序了，那时只能用旧的完整包。

### 为什么必须是 Pre-release

电商版虽已停掉，但已交付出去的电商版旧程序仍每天读 `releases/latest/download/update.json`。GitHub 不会把 Pre-release 当作 Latest，所以大众版的发布不会出现在那个地址上。即使出现了，电商版程序也只接受格式 1 的清单，会拒绝大众版的格式 2 清单并显示一条更新出错的提示，不会装上大众版。

### 大众版只能上传的文件

| 可以上传 | 说明 |
|---|---|
| `release/creative/<版本>/upload/update.json` | 管理工具生成并签名 |
| `release/creative/<版本>/upload/ImageWorkbench-update-<版本>.zip` | 更新包，不带内置 Claude Code，不带 ffmpeg |
| `.tools\ffmpeg-component\ImageWorkbench-ffmpeg-n8.1.3-41-r1.zip` | 成片组件（见上面的表） |
| `ffmpeg-n8.1.3-41-ga8029b6528-source.tar.gz`、`FFmpeg-Builds-b9ebe81995-source.tar.gz` | 成片组件对应的源代码和构建脚本 |

**不要上传**：`release/creative/<版本>/ImageWorkbench-<版本>.zip`（完整包，含内置 Claude Code，只私下发）、`release/creative/build/` 下的任何东西。

### 需要完整包的情况

- 0.7.32 之前发出去的大众版没有更新功能。
- 某一版换了内置 Claude Code：更新包不带它，所有人这一版都要完整包。
- 某一版换了浏览器运行组件：更新包会带上它，但跳过了这一版的顾客之后更新时会被拒绝，需要完整包。
- 只是缺 ffmpeg 不需要完整包：0.9.20 起程序自己下载成片组件。

## 公开发布后仍然存在的风险

- **源码是公开的**：任何人都能从 `RimuruTempest0/dream-gen-workspace` 自行构建一个不带签名公钥的开发者版，自己填线路和 Key 不受限地使用。授权（试用、激活、有效期）只对使用官方交付包的托管版顾客有效；它保护的是你的线路、Key 和交付包，不是软件本身。
- 仓库里能看到你用过的上游中转站和 LLM 地址（文档和教程里的示例），以及历史更新记录里出现过的软件标识（`IW-…`）。软件标识本身不能激活软件，但能对应到具体的人；需要的话可以从文档里删掉（历史提交里仍会保留）。

- 内置技能本身对顾客公开（用户决定，0.7.17 起），不算泄露。
- 更新包对外公开后，任何人都能下载程序本体；没有 `customer.dat` 时不能生图。有效的 `customer.dat` 被复制到别的电脑仍可使用（没有设备绑定），也要等网关。
