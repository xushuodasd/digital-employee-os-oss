# Tokens

七曜的色彩、排版和控件规范见 [网站设计规范](../../DESIGN.md)。组件和页面通过设计变量取值。

## 使用

```ts
import '@deos/tokens/tokens.css';
```

或直接：

```css
@import '../../packages/tokens/tokens.css';
```

## 约定

- 浅色默认在 `:root`，深色覆盖在 `[data-theme='dark']`。
- 浅色的主操作用 `--qiyao-action`，深色的主操作用 `--qiyao-frost`。通用组件通过 `--brand` 和 `--brand-on` 随主题切换。
- 间距只用 `--spacer-4/8/12/16/20/24/32/40`。
- 圆角只用 `--radius-sm/md/lg/xl/full`。
- 阴影只用 `--shadow-1/2/3`。
- 默认组件正文取 `--text-body`，金额、价格和用量使用等宽数字。
- 低端机模式由 Shell 加 `data-perf='low'`，组件内关闭毛玻璃和动画。

## 新增 token

1. 先检查现有设计变量能否表达新用途。
2. 在 `tokens.css` 中验证浅色和深色取值，涉及颜色时检查对比度。
3. 更新组件和 [网站设计规范](../../DESIGN.md)。
