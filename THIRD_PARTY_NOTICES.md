# 第三方组件与素材

下列组件和素材保留各自的授权及版权声明。安装依赖的版本见 [npm 锁文件](package-lock.json)、[Go 工作区](go.work) 下各模块的 `go.mod` 和 `go.sum`。这些依赖适用各自的许可证。

| 组件                                                                  | 仓库内的用途                                                                                                         | 许可                                                                                                            |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [Microsoft Fluent Emoji](https://github.com/microsoft/fluentui-emoji) | [应用图标](apps/shell/src/shell/app-art/)采用缩放后的 3D 插画                                                        | [MIT](apps/shell/src/shell/app-art/LICENSE)                                                                     |
| Pi                                                                    | [巡星引擎随附的 Pi 核心](apps/control-plane/internal/cloudagent/qiyaoengine/desktop/vendor/pi/pi-core.js)            | [MIT](apps/control-plane/internal/cloudagent/qiyaoengine/desktop/vendor/pi/LICENSE)                             |
| TypeBox                                                               | Pi 核心随附的类型库                                                                                                  | [MIT](apps/control-plane/internal/cloudagent/qiyaoengine/desktop/vendor/pi/THIRD_PARTY_NOTICES/typebox-LICENSE) |
| [FluentOS-On-Web](https://github.com/YoYoPAN1115/FluentOS-On-Web)     | [桌面样式](apps/shell/src/shell/fluent.css)和 [fluent-1 至 fluent-6 壁纸](apps/shell/src/shell/assets/fluent/)的来源 | MIT，全文见下方                                                                                                 |

## FluentOS-On-Web

```text
MIT License

Copyright (c) 2026 YoYoPAN1115

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
