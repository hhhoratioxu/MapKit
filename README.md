# MapKit

基于 [NSRingo/MapKit](https://github.com/NSRingo/MapKit) 的 Apple 地图服务配置与修复，保留原有地区、服务和图层选项。

- [Loon 插件](https://raw.githubusercontent.com/hhhoratioxu/MapKit/main/Loon/script/MapKit.lpx)
- [macOS 卫星 3D 自动恢复与实机验收](docs/macos-native-refresh.md)
- [Surge for Mac 模块订阅](https://raw.githubusercontent.com/hhhoratioxu/MapKit/main/Surge/script/MapKit.NativeRefresh.sgmodule) · [辅助程序和实机验收](docs/macos-surge-native.md)

Loon 插件提供原有的 16 项选项，运行脚本固定到已验证的提交。macOS 自动恢复工具沿用这 16 项设置，在 GeoServices 刷新中国区清单后恢复海外卫星 3D。选中中国区的图层沿用 Apple 原始中国区清单，搜索及导航可沿用原生高德端点。已在 Surge for Mac 运行时完成真实清单刷新，并验收巴黎实景 3D 与带高德来源标记的上海卫星 2D。

构建与自动回归：

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build:loon
node --test test/*.test.js
```

原作者与本仓库修改的版权说明见 [NOTICE](NOTICE) 和 [LICENSE](LICENSE)。
