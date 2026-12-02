# SafariAria2

「本机 aria2」是一个 macOS Safari 扩展，可以把网页下载链接交给同一台 Mac 上的 aria2，并在工具栏查看下载进度。

## 安装 Safari 扩展

### 从 Releases 安装（Apple Silicon）

需要搭载 Apple Silicon 的 Mac，系统为 macOS 15 或更新版本。

1. 在最新 Release 的 **Assets** 中下载文件名以 `-macOS-arm64.zip` 结尾的 ZIP。[打开 Releases](https://github.com/Kimlon/SafariAria2/releases/latest)
2. 解压 ZIP，将 `Local Aria2.app` 放入「应用程序」或 `~/Applications`。已有安装时，在原位置替换 App。然后打开 `Local Aria2.app` 一次。
3. 在 Safari → 设置 → 扩展中勾选「本机 aria2」。也可以在 App 内点击「打开 Safari 扩展设置」。

启用扩展后，可以继续配置下载服务和自动接管。[连接本机 aria2](#连接本机-aria2) · [开启自动接管](#开启自动接管)

发布包使用 Apple Development 签名。若 macOS 因签名校验阻止打开，可按下一节从源码构建并签名。

### 从源码构建并安装

运行需要 macOS 15 或更新版本。工程已用 Xcode 27.2 验证可打开。

1. 克隆仓库或下载完整源码。在 Xcode 中打开 `Local Aria2/Local Aria2.xcodeproj`。
2. 在 `Local Aria2` 和 `Local Aria2 Extension` 两个目标的 **Signing & Capabilities** 中，选择同一个可用的开发团队进行签名。
3. 选择 `Local Aria2` 方案和 **My Mac**，点击 **Run**，首次运行签名后的 `Local Aria2.app`。
4. 在 Safari → 设置 → 扩展中勾选「本机 aria2」。也可以在 `Local Aria2.app` 中点击「打开 Safari 扩展设置」。使用多个 Safari 用户场景时，在「用户场景」的扩展列表中为下载时使用的场景启用它。如果列表中有同名旧扩展，启用刚构建的 App 对应的一项。

如果签名时遇到 Bundle Identifier 冲突，为宿主设置一个可用的标识符，并将扩展标识符设为宿主标识符加 `.Extension`。把 `WebExtension/background.js` 的 `applicationID` 和 `Local Aria2/Local Aria2/LocalAria2App.swift` 的 `extensionID` 分别更新为新的宿主和扩展标识符。

[Apple 的 Safari Web 扩展安装文档](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)

## 连接本机 aria2

扩展固定连接 `http://127.0.0.1:6800/jsonrpc`。如果还未安装 aria2，可以运行 `brew install aria2`。

首次配置时，创建 `~/.aria2` 目录，将以下设置保存到 `~/.aria2/aria2.conf`，并把 `REPLACE_WITH_YOUR_SECRET` 换成自己的随机密钥。已有 aria2 服务时，检查服务实际使用的配置文件，更新后按原方式重启。

```ini
enable-rpc=true
rpc-listen-all=false
rpc-listen-port=6800
rpc-secret=REPLACE_WITH_YOUR_SECRET
```

如果 aria2 尚未运行，可在终端执行以下命令，将文件存入「下载」目录。使用期间保持终端窗口打开。

```sh
aria2c --conf-path="$HOME/.aria2/aria2.conf" --dir="$HOME/Downloads"
```

在 Safari 工具栏点击「本机 aria2」，展开「RPC 密钥」，输入与配置文件中相同的密钥并点击「保存」。aria2 未设置密钥时留空。点击「测试连接」，看到「已连接 · 版本号」即表示连接成功。

[aria2 官方配置手册](https://aria2.github.io/manual/en/html/aria2c.html)

## 开启自动接管

「自动接管直链」默认关闭。开启后，超过阈值的文件由 aria2 下载。文件小于或等于阈值，或大小未知时，由 Safari 下载。默认阈值为 50 MiB。

1. 打开要下载的网页。在 Safari → 设置 → 扩展中选中「本机 aria2」，点击「编辑网站…」，将该网站设为「允许」。[Apple 的扩展网站权限说明](https://support.apple.com/zh-cn/102343)
2. 点击 Safari 工具栏上的「本机 aria2」，打开「自动接管直链」。要调整阈值，在开关下方输入 0 或更大的整数（单位为 MiB），点击「保存」。下一次下载即按新阈值分流。
3. 刷新刚授权的网页，普通左键点击 ZIP 或 DMG 直链。Safari 接收的文件会出现在浏览器下载列表中，aria2 接收的文件可在扩展面板的「下载任务」或「最近记录」中查看。

自动接管适用于普通左键点击后在当前标签页打开的 HTTP 或 HTTPS 链接。在 GitHub Release 的 Assets 中，扩展按下载路径识别附件，任何后缀和无后缀的附件都会按大小分流。其他直链需要有 `.zip`、`.dmg` 等受支持的文件后缀，或带有 `download` 属性。脚本触发或经过重定向的下载可能仍由 Safari 处理，依赖登录 Cookie 的链接可能无法由 aria2 下载。

无论文件多大，都可以右键点击链接并选择「用本机 aria2 下载」，或把 HTTP 或 HTTPS 直链粘贴到工具栏面板的「下载链接」输入框，再点击「发送」。面板可查看正在下载的任务和最近 10 条历史记录。
