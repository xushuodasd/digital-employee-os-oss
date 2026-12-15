# 个人程序只在 WebOS 窗口内打开

日期：2026-12-07

## 背景

用户在 WebOS 里打开巡星生成的个人程序时，应用被打开在客户机浏览器的新标签页；应用内容里的外链还会继续打开到宿主浏览器。要求所有个人程序只在 WebOS 容器内查看和使用。

## 现状

- [PersonalAppsHost.tsx:429](../../../apps/shell/src/personal-apps/PersonalAppsHost.tsx) 的「打开程序/预览程序」先 `window.open('about:blank', '_blank')`，再导航到票据地址。这是顶层标签页，不受 iframe sandbox 约束。
- [PersonalProgramHost.tsx:114](../../../apps/shell/src/personal-apps/PersonalProgramHost.tsx) 的「在窗口打开/预览」使用隔离来源 iframe，`sandbox="allow-forms allow-scripts allow-same-origin"`，没有 `allow-popups` 和 `allow-top-navigation`，应用内弹窗和顶层跳转已被浏览器拦截。
- [workspace_web.go:32](../../../apps/control-plane/internal/httpapi/workspace_web.go) 的程序 CSP 只有 `default-src` 等资源策略；顶层页面里的 `window.open`、`target="_blank"`、`location.href` 不受限制。
- 没有针对个人程序的浏览器 E2E 用例；单测覆盖了窗口和独立页面两条打开路径。

## 目标

1. WebOS 内所有个人程序在窗口内打开。
2. 应用内容不能打开客户机浏览器的新页面、新窗口或浏览器首页。
3. 部署未配置窗口来源时给出明确错误，不回退到浏览器标签。

## 非目标

- 不改变应用自身的同源导航；应用内页面跳转仍在该窗口内完成。
- 不处理「网页」阅读器的「在系统浏览器打开」按钮和巡星对话里的外链；这些是可信界面的显式用户动作。
- 不处理系统设置里登记的容器 Web 应用端口；它们需要单独的窗口宿主，列为后续项。

## 方案

1. 移除 `PersonalProgramVersion` 的新建标签打开路径与「打开程序/预览程序」按钮，只保留 `useDesktopStore.openApp('personal-program', ...)` 的窗口路径。
2. 在个人程序响应上增加 CSP `sandbox allow-forms allow-scripts allow-same-origin`，作为独立页面和内嵌框架之外的第二道约束；`frame-ancestors` 保持现状。
3. 窗口来源不可用时提示「部署未开放程序窗口」，不提供浏览器标签回退。
4. 更新单测：删除 `window.open` 断言，改为断言只有窗口按钮、没有独立页面按钮。
5. 新增 Playwright 用例：在窗口内打开个人程序，触发应用内外链，断言浏览器没有新增 page 或 window。

## 风险

- CSP sandbox 可能影响依赖顶层导航的应用。个人程序契约本就要求同源交互，验收用样例应用覆盖主要操作。
- 移除新标签路径后，未配置 `PERSONAL_PROGRAM_FRAME_ORIGIN` 的部署无法打开程序。这是显式部署前置条件，错误文案和运行手册都要说明。

## 验收

- `npm run check`、`npm run test:e2e`。
- 本地 Linux 工作区：窗口打开、预览、刷新恢复，外链不产生新页面。
