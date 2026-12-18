# Antigravity 哈基米主题 · Windows 使用指南

这套主题现已原生支持 **Windows 10 / 11** 与 **macOS**（同一份代码，零 `npm install` 依赖）。

## 1. 环境要求
- 已安装 **Antigravity**（Windows 版）
- 已安装 **Node.js 22+**（[https://nodejs.org](https://nodejs.org)，需使用内置 `WebSocket` 与 `fetch`）

## 2. 复制主题目录到 Windows
把整个 `.agent-theme` 文件夹原样复制到 Windows 任意位置（推荐用户主目录）：
```text
C:\Users\<你的用户名>\.agent-theme\
├── gemini-loop\          # 主题引擎、桌宠、脚本、素材
└── themes\custom\        # 4K 动态壁纸 bg.mp4 与静态壁纸 bg.jpg
```
> 所有路径现已改为自动相对定位，即使放在 `D:\Tools\.agent-theme` 等自定义目录也能正常运行。

## 3. 一键启动
进入 `gemini-loop` 目录，双击运行：
- **`start-windows.bat`**
  - 自动在后台静默启动 `loop-companion.mjs`（端口 `19829`）
  - 自动以 CDP 主题模式启动 / 重启 `Antigravity.exe`
  - 自动挂载 4K 动态壁纸、晶曜/丝绒/极光玻璃质感、侧边栏几何装饰与哈基米桌宠

## 4. （可选）安装开机自启 & 桌面主题快捷方式
在 `gemini-loop` 目录右键 **`install-windows-autostart.ps1`** → 选择 **“使用 PowerShell 运行”**（或在终端执行）：
```powershell
powershell -ExecutionPolicy Bypass -File .\install-windows-autostart.ps1
```
将会自动完成：
1. 注册开机静默后台启动（通过 `wscript.exe` 无黑框弹出）
2. 在桌面生成 **`Antigravity (哈基米主题)`** 快捷方式，以后直接双击它打开即可

如果希望 **不开机自启、不常驻后台，仅通过桌面快捷方式按需启动**（搭配桌宠「设置 → 随 Antigravity 退出自动关闭」使用）：
```powershell
powershell -ExecutionPolicy Bypass -File .\install-windows-autostart.ps1 -ShortcutOnly
```

如需停止、还原原生或彻底卸载：
- 仅停止后台服务：双击 `stop-windows.bat`
- **一键卸载（推荐）**：直接双击 **`uninstall-windows.bat`**（或在桌宠面板「设置 → 🗑️ 还原原生 / 卸载主题」操作）：
  - 自动实时还原正在运行的 Antigravity 原生外观（无需修改程序本体）；
  - 自动删除开机自启快捷方式、桌面快捷方式、`floating-pet-win.exe` 与 `%LOCALAPPDATA%\AntigravityHakimiPet` WebView2 缓存；
  - 可交互选择保留主题目录或彻底删除整个 `.agent-theme` 目录（也可命令行执行 `uninstall-windows-autostart.ps1 -Purge`）。

## 5. Windows 原生全桌面悬浮与说明
- **桌宠宿主（默认原生全桌面悬浮）**：Windows 10/11 现已自动使用 **`floating-pet-win.cs`**（首次运行由系统内置 `.NET Framework csc.exe` 自动编译为 `floating-pet-win.exe`，复用系统预装的 Edge WebView2 Runtime，零额外安装依赖），创建独立无边框每像素透明置顶悬浮窗，完整支持 **全桌面/多显示器自由悬浮**、一键切换“跟随 Antigravity 联动”、120Hz 顺滑拖拽、2D 四边弹射散步、像素级点击穿透、60Hz 星光逗猫棒、独立快捷面板及全部 59 个彩蛋（含 15 位 AI 娘联动）。
  - 如需切回窗口内嵌模式，可设置环境变量 `PET_HOST_MODE=embedded`；若本机缺少 WebView2 Runtime 也会自动平滑回退为内嵌模式。
- **自定义 Antigravity 安装路径**：如果 `Antigravity.exe` 安装在非默认目录且未在运行，启动前设置一次用户环境变量 `ANTIGRAVITY_BIN` 指向 `Antigravity.exe` 即可。
- **端口冲突**：默认使用 `127.0.0.1:19829`，可通过环境变量 `HAKIMI_PORT` 自定义。
