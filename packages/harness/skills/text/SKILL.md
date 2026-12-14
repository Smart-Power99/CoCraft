---
name: text
description: 读写 TXT、Markdown、CSV、JSON 等文本，精确替换内容。
---

用 text_create 生成 UTF-8 文件。修改前用 read_attachment 读取原文，再用 text_replace 精确替换。

使用当前会话文件 ID 定位原件。匹配不唯一时扩大上下文，不做全局替换。保持分隔符、标题、代码围栏和未要求修改的内容。写入后回读关键片段。
