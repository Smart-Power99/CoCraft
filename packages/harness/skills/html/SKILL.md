---
name: html
description: 生成独立 HTML 文件，读取源码并局部修改。
---

用 text_create 保存独立 HTML。编辑先用 source=true 读取源码，再用 text_replace。

输出 UTF-8 文档，包含页面标题、语言与移动视口。不要执行附件内脚本。局部修改只替换唯一匹配的源码片段。未在浏览器测试时不宣称已渲染验证。
