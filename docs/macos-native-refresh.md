# macOS 卫星 3D 自动恢复

适用于原生「地图」使用中国区 GeoServices 清单、现有 MapKit 设置选择海外卫星 3D 的 Mac。工具使用当前账户的 LaunchAgent，在系统替换地图清单后自动合成图层。启动时正在运行的「地图」会在修复后正常关闭并重新打开，以读取新清单。平时仅检查文件变化，每分钟做一次补充检查。

Apple 的中国大陆地图服务采用高德。在自动恢复工具中，选为 `CN` 的图层类别沿用 Apple 原始中国区清单里的样式。搜索和导航沿用现有选项，`AutoNavi` 对应中国区原生高德端点。 [Apple 地图与隐私](https://www.apple.com/legal/privacy/data/zh-cn/apple-maps/)

GeoServices 和补充清单都经 Apple 原有 HTTPS 服务下载。Surge for Mac 可以查看这些连接和图块流量。TLS 加密及证书校验遵循客户端原有设置。 [Surge 官方 MITM 文档](https://manual.nssurge.com/http/mitm.html)

## 安装和卸载

准备 Node.js 24 和现有 MapKit 的完整 16 项设置 JSON，其中 `Satellite3D` 为 `XX`。工具接受直接包含 16 项设置的对象，也接受带 `arguments` 对象的原有记录。

从 [GitHub Release](https://github.com/hhhoratioxu/MapKit/releases/tag/macos-refresh-v1.0.1) 解压安装包后，以登录 Mac 的当前用户执行下列命令。将参数路径替换为自己的配置文件。安装后后台任务随用户登录加载，并使用安装时的 Node.js 路径。通过相同命令升级时，工具会从已有备份校正仍在使用的旧版清单。

```sh
node mapkit-macos-refresh.mjs install /path/to/arguments.json
node mapkit-macos-refresh.mjs status
```

卸载会停止自动恢复，并从最近一次备份撤回当前仍由工具拥有的更改。初次安装前的手动修复可以通过 [原有本机修复工具](https://github.com/hhhoratioxu/MapKit/blob/main/docs/macos-native-repair-2026-11-14.md) 的备份还原。

```sh
node mapkit-macos-refresh.mjs uninstall
```

## 实机验收

2026-12-07，在 macOS 27.3（26C5056a）和 Surge for Mac 6.13.0 上，先备份并移开已修复清单，由原生「地图」发起完整的 Apple 清单下载。后台任务自动将 41 个图层记录合成为 64 个，保留中国区卫星 2D 的版本 68 和 12 个海外实景 3D 记录。这一轮从触发到完成清单修复约 23 秒，随后后台任务正常重开「地图」。

- 中国区的底图、2D 卫星、交通、兴趣点、道路、地球和公共交通七类图层记录与 Apple 原始清单一致。上海外滩地点卡显示高德来源，Surge 记录到高德地点查询。 [上海实机截图](https://github.com/hhhoratioxu/MapKit/releases/download/macos-refresh-v1.0.1/shanghai-native-amap.jpg)
- 巴黎铁塔在同一轮实测中正常显示卫星贴图和立体建筑。 [巴黎实机截图](https://github.com/hhhoratioxu/MapKit/releases/download/macos-refresh-v1.0.1/paris-satellite-3d-v101.jpg)
- 69 项回归测试通过，涵盖原生清单更新、升级后修复旧缓存、下载失败和并发更新。

此结果覆盖上述 macOS 系列与环境。若 Apple 改动清单格式，工具会保留系统写入的数据，并在 `status` 显示失败原因。地图拒绝正常退出时，修复后的清单仍保留在本机，状态会显示等待重载。

## 从源代码构建

按仓库原有流程安装锁定的依赖，再生成独立的 macOS 安装脚本。安装包内已包含运行时 JS，不需要在使用者的 Mac 上安装 npm 依赖。

```sh
npm ci --ignore-scripts --no-audit --no-fund
node node_modules/rollup/dist/bin/rollup -c scripts/rollup-macos-refresh.config.mjs
node --test test/*.test.js
```
