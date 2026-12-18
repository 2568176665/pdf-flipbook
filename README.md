# PDF Flipbook

基于 **Vite + TypeScript（严格模式）+ React + pdfjs-dist + Three.js WebGL2** 构建的 3D PDF 翻页画册应用与可嵌入组件库，保留 CSS 3D 降级引擎、独立内存预算缓存与可访问性支持。

## 技术架构

- **构建与语言**：Vite + TypeScript 严格模式（`strict`、`noUncheckedIndexedAccess`）；支持应用构建、ESM 库模式（`vite.lib.config.ts`）以及 Web Component（`<pdf-flipbook>`）封装。
- **应用外壳**：React 19 + 实例隔离的 Zustand store（仅管理当前页、跨页模式、缩放、主题、侧栏与弹窗开关等低频状态）。
- **PDF 渲染**：`pdfjs-dist`（ESM + Web Worker），通过 `getDocument()`、`page.render()`、`RenderTask.cancel()` 渲染为 `ImageBitmap`，并挂载官方 `TextLayer` 与 `AnnotationLayer` 提供文本搜索、屏幕阅读器、链接与表单支持；画册文本层已禁用选中，避免拖选高亮干扰翻页。
- **3D 卷曲与降级引擎**：
  - `WebGLFlipEngine`：Three.js WebGL2 + 自定义 GLSL `ShaderMaterial`（圆柱/贝塞尔卷曲变形、纸张厚度、高光、书脊/投射阴影与双面纹理映射）。
  - `CssFlipEngine`：实现同一套 `FlipEngine` 接口的 CSS 3D 降级引擎，在低端设备或不支持 WebGL2 时自动降级。
  - 统一由自写 `RafLoop`（`requestAnimationFrame` + clamped `deltaTime`）驱动翻页动画、拖拽回弹与惯性，React 不参与 60fps 更新。
- **缓存与预取**：独立于 UI 的 `PageCacheManager`（LRU + 优先级队列：`当前跨页 > 下一跨页 > 再后两跨页 > 上一跨页 > 缩略图`），翻页动画期间持续预取，按真实纹理字节数计算预算并对高 DPR 设上限。
- **样式与原生弹窗**：原生 CSS（`@layer`、CSS 变量、`light-dark()`、Container Queries）与原生 `<dialog closedby="any">` / `popover` 交互。

## 常用命令

```bash
npm install
npm run dev          # 启动本地开发服务器
npm run typecheck    # TypeScript 严格类型检查
npm run build        # 类型检查并构建应用产物到 dist/
npm run build:lib    # 构建库与 Web Component 产物到 dist-lib/
npm test             # 运行 Vitest 单元测试
npm run test:e2e     # 运行 Playwright 视觉回归与 E2E 测试
```

## 阅读与视觉回归

默认画册位于 `public/pdf/Product Catalog.pdf`。可通过 `/?engine=css&mode=double&theme=dark#page=3` 指定引擎、模式、主题和起始页。分享链接中的 `#page` 优先于查询参数 `page`。搜索和主题切换位于工具栏的“更多”菜单。

双页模式下点击封面或右页前进，点击左页后退。单页模式下轻触页面左右半区切换前后页。横向滑动可以翻页，放大后拖动可平移画面。画册文字已禁用选中，从文字区域开始拖动同样可以翻页，不会出现选框高亮。开启系统“减少动态效果”后可直接切换页面。

宽屏下按住进度条可查看页码，拖动时画册同步跳转。滚轮以鼠标指针为中心缩放，停止滚动后补绘当前页面的高清内容。也可点击页码输入目标页并按 Enter。点击工具栏的缩放百分比可在适应屏幕和 175% 之间切换。

运行 `npm run test:e2e -- -g "Visual regression"` 可单独对比视觉基准。Playwright 使用本地 Vite 开发服务器和测试生成的 PDF，在 1280 × 720 视口下检查 WebGL 的四档 DPR 和 CSS 降级引擎的 DPR 1，每组均覆盖明暗主题。仓库内的截图基准对应 Windows Chromium。

## 加载性能与部署

- PDF.js 按需分段请求 PDF，服务器需支持 HTTP Range（返回 `Accept-Ranges: bytes` 与 `206 Partial Content`）；本地开发与 `vite preview` 已通过 `vite.config.ts` 中的中间件声明，Cloudflare Pages 部署通过 `functions/pdf/[[path]].js` 在边缘补全 Range 响应（`/pdf/*` 静态文件不支持 Range 时自动切片返回 206）。不支持 Range 的静态服务器会回退为完整下载。
- 生产环境建议为 JS 与 PDF.js Worker 开启 gzip/brotli；`vite preview` 已自动压缩。`public/_headers` 为带哈希的 `/assets/*` 设置一年 immutable 缓存，并为图片、音效与 CMap 设置长缓存；PDF 由 Pages Function 设置 5 分钟缓存以保证换版后能及时更新。
- `index.html` 内联首屏静态加载占位，HTML/CSS 到达即可显示背景与加载动画；React 挂载后自动替换。PDF 文本/链接图层与分享、帮助、搜索弹窗通过动态 import 延迟加载，避免阻塞首屏主包解析。
- `npm run build` 会自动执行 `npm run optimize:pdf`，压缩并线性化 `public/pdf/Product Catalog.pdf` 后再构建站点。该步骤需要 Python 3.11+ 和 pip，首次运行会通过 pip 自动安装固定版本的 PyMuPDF、Pillow、pikepdf 到 `node_modules/.cache`，不依赖 uv。更新画册时直接替换该 PDF 后重新运行 `npm run build` 即可；已优化的文件会通过元数据标记跳过重复压缩。也可单独运行 `npm run optimize:pdf`。

## 嵌入方式

先运行 `npm run build:lib`。以下示例使用支持 ESM 的打包工具，路径相对于项目根目录。宿主项目需安装 React、React DOM、Three.js 和 pdfjs-dist，并提供 `public/cmaps/`、`public/images/` 和 `public/sound/` 对应的静态资源。组件容器需设置高度。

### React 组件

```tsx
import { FlipbookViewer } from './dist-lib/pdf-flipbook.js';
import './dist-lib/pdf-flipbook.css';

<FlipbookViewer
  source="/pdf/Product Catalog.pdf"
  engine="auto"
  theme="light"
  maxDpr={2}
/>
```

### Web Component

```html
<script type="module">
  import { registerFlipbookElement } from './dist-lib/pdf-flipbook-element.js';
  registerFlipbookElement();
</script>

<pdf-flipbook src="/pdf/Product Catalog.pdf" engine="auto" theme="light"></pdf-flipbook>
```

Web Component 可观察属性包括 `src`、`page`、`engine`、`theme`、`page-mode`、`direction`、`sound`、`download`、`search` 和 `max-dpr`；在 `ready` 事件之后修改这些属性同样会同步到画册状态与页面缓存。React 组件支持 `scrollWheel` 与 `zoomRatio` 手势配置。

旧版 `singlePageMode` 选项已移除，请改用 React 的 `pageMode="single"` 或 Web Component 的 `page-mode="single"`。
