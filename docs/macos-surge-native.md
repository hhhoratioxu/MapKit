# Surge for Mac 原生地图模块

「MapKit 原生地图」是本地 Surge 模块，保留 Apple 原始中国区图源和现有 MapKit 参数，由 Surge 启动或定时唤起 macOS 本机辅助程序。辅助程序使用独立的 Node.js，在 Apple 刷新清单时补回海外卫星 3D。正在运行的「地图」会正常重开并读取新清单。

模块通过 Surge 的事件和定时脚本访问本机回环地址。辅助程序由当前用户会话的 socket 按需启动，只接受安装时生成的本机凭据，每六分钟由模块续期。Apple 地图流量沿用现有 Surge 路由及原有 HTTPS 连接。 [Surge 模块手册](https://manual.nssurge.com/profile/module.html) · [Surge 定时脚本手册](https://manual.nssurge.com/scripting/cron.html)

## 订阅地址

在已安装并绑定辅助程序的 Mac 上，在 Surge 的「模块」中从 URL 导入「MapKit 原生地图（订阅）」。启用订阅版后，可关闭原来的本地模块。订阅脚本仅从 Surge 的本机存储读取绑定信息。 [Surge 模块订阅](https://raw.githubusercontent.com/hhhoratioxu/MapKit/main/Surge/script/MapKit.NativeRefresh.sgmodule)

## 安装

使用 Node.js 24 和 Xcode 或 Command Line Tools。在仓库安装锁定的依赖后构建，向安装脚本传入当前 Surge 的配置目录和现有 MapKit 的设置 JSON。

```sh
npm ci --ignore-scripts --no-audit --no-fund
node node_modules/rollup/dist/bin/rollup -c scripts/rollup-macos-refresh.config.mjs
node scripts/install-surge-native.mjs "/path/to/Surge profiles" "/path/to/arguments.json"
surge-cli module enable 'MapKit 原生地图'
surge-cli script run MapKit.NativeRefresh
```

安装生成的 `MapKit.NativeRefresh.sgmodule` 可以在同一台 Mac 上直接使用。首次运行本地模块的 `MapKit.NativeRefresh` 脚本会绑定辅助程序，随后订阅版沿用同一个绑定。另一台 Mac 需要先安装自己的辅助程序并完成该绑定。

从旧版自动恢复迁移时，先确认 Surge 能唤起新程序，然后停用旧的 `io.github.hhhoratioxu.mapkit.native-refresh` 定时任务。两者共享原有 16 项设置和清单备份，辅助程序在旧任务仍加载时会等待切换。模块及辅助程序状态可用 Surge 的模块列表和 `~/Library/Application Support/MapKit/surge-native/status.json` 核查。

## 实机验收

2026-12-07，macOS 27.3（26C5056a），Surge for Mac 6.13.0，独立 Node.js 24.23.0。停用原有任务后，观察到原生 GeoServices 完整下载了 Apple 的中国区清单。辅助程序约 9 秒内将 41 个记录合成为 64 个，自动重开「地图」。巴黎铁塔显示带贴图的 3D 建筑，上海外滩显示中国区卫星 2D 和高德来源。停止辅助程序后，下一次 Surge 定时执行自动唤起了新的进程。69 项现有回归测试通过。
