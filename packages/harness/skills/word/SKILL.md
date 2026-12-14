---
name: word
description: 读取、创建 DOCX，保留原版式替换段落中的文字。
---

创作用 word_create。修改时先 word_read，再用 word_replace_text 保存副本。

定位所需段落，区分新建和修订。修改前核对目标文字是否多次出现。工具会替换所有匹配，局部目标有歧义时先澄清。生成后核对替换数量和关键段落。
