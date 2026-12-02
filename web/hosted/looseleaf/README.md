# Looseleaf 素材

CoCraft 线上 H5 的手绘素材来自 [Looseleaf](https://github.com/kevintngo/looseleaf)（MIT）：纸纹、墨线框、印章、划线、图标、吉祥物和 Kevin Sans 字体。

这个目录只在**构建之前**用，不进前端包，也不参与 `tsc --noEmit`。

```
web/hosted/looseleaf/
├── generate.ts   生成器：调用下面的引擎出图，写到 src/looseleaf/materials/
├── upstream/     Looseleaf 引擎的一个子集（源码副本）
└── LICENSE       Looseleaf 的 MIT 许可
```

## 重新生成

```sh
node web/hosted/looseleaf/generate.ts          # 覆盖 src/looseleaf/materials/，并删掉不再产出的旧文件
node web/hosted/looseleaf/generate.ts --check  # 只校验已提交的素材是否最新，过期则退出码非 0
```

只需要 Node（>= 24.11，用到自带的类型擦除），不用装依赖，不用打包器。所有随机都来自固定的 seed，同样的输入重复生成逐字节一致。

**什么时候要重新生成**

- 改了 `src/styles/tokens.css` 里 `--ll-*` 调色板的取值。素材里的颜色是从那里读出来写死的。
- 想要新的墨线框、印章、图标或吉祥物：在 `generate.ts` 里加一条，再运行一次。

## 产物

都在 `src/looseleaf/materials/`，由样式表通过相对路径引用，Vite 构建时改写成带哈希的文件。

| 目录 | 内容 | 用在哪里 |
| --- | --- | --- |
| `frame/` | 气泡、按钮（五种样子 × 各状态）、输入框、开关、分段、标签、提示条、头像圆环、勾选框 | 按钮和气泡的墨线框，输入框的铅笔框 |
| `mark/` | 红铅笔划线、蓝笔下划线、荧光黄高亮 | 划掉办完的事、强调 |
| `prop/` | 橡皮章章面（红、绿、蓝）、胶带、长尾夹 | 「已确认」「当前采用」的章，纸边的文具 |
| `edge/` | 四条手绘铅笔线（横三个 seed，竖一个） | 拼任意大小的框、画分隔线；颜色由 CSS 给 |
| `icon/` | 手绘图标的剪影（20px 和 16px 两套） | 顶栏返回和关闭、对勾、小箭头；颜色跟随文字 |
| `mascot/` | 一截铅笔的贴纸（打招呼、摊手、探头、出错、思考） | 空状态、加载中、AI 回复失败 |
| `doodle/` | 铅笔涂鸦 | 字标、AI 回复中的状态条 |
| `rule/` | 引用竖线、表格线 | AI 正文 |
| `tex-*.png` | 纸纹和亚麻桌布 | 桌面与纸面 |
| `grain-stamp.png` | 印章的颗粒 | 章面和章上的字共用的遮罩 |
| `icons.css` | 每个图标的遮罩规则和盒子尺寸 | 由 `common.css` 引入 |

生成器只出样式里用得到的东西。要新图标或新姿态，先在 `generate.ts` 顶部的清单里加上，再生成。

## 在样式里怎么用

三种方式，按元素类型选。说明和现成的规则都在 `src/styles/common.css`。

1. **普通元素（按钮、气泡、标签、提示条）**：墨线画在 `::before` 上，用 `border-image` 九宫格或三段伸缩。图形向四周伸出 12px（`--ll-frame-pad`），所以相邻元素之间要留出这段距离，带滚动裁剪的容器内边距不小于 14px。
2. **替换元素（`<input>`、`<textarea>`、`<select>`）和排得很紧的按钮**：没有伪元素或不能向外伸 12px，墨线画在元素自己的透明边框上，再用 `border-image-outset` 向外伸。
   - **图片边带的宽度必须等于切片值**，也就是「透明边框 + 外伸」。例如边框 8px、外伸 12px，就写 `border-image: … 20 fill / 20px / 12px stretch`。
   - 把宽度写成透明边框的宽度（上例写成 `8px`）不会报错，但图会被挤扁并整体外移约 7px：上下两条线被滚动容器裁掉，只剩几条竖线。输入框、技能标签都出过这个问题。改这类规则后，放大看一眼四条边是否都在盒子上。
3. **要跟着文字变色、或者尺寸任意的线**：用 `mask-image` 取形状，`background-color` 给颜色（图标、四条边、分隔线）。

Looseleaf 自己的排版线是当成遮罩、由 CSS 上色的；直接当背景图用会又黑又重。

## 和上游的差异

- 来源：`kevintngo/looseleaf` 的 `4bdb647`（2026-11-01）。
- `upstream/lib/ink/` 只收了出图用得到的部分：引擎核心、用到的配方、纸张道具、美术数据、预生成的纹理。没收 React 层、图表、贴纸、场景和纸面的 React 组件。
- 为了让 Node 直接运行，`@/lib/ink/…` 的别名全部改写成带 `.ts` 后缀的相对路径；`recipes/card-ink.ts` 原来从总入口导入两个函数，改成直接从 `shapes.ts` 导入。其余源码未改。
- 字体 `KevinSans-Regular.woff2`、`KevinSans-Bold.woff2` 在 `src/looseleaf/fonts/`，同样来自 Looseleaf（MIT）。只含拉丁字形，中文回退到系统字体。

## 运行时开销

页面里不运行 Looseleaf 的引擎，也没有逐元素的尺寸观察器。每个元素只是一张图片（或一个 CSS 遮罩），所以长列表里的气泡和按钮开销是固定的。
