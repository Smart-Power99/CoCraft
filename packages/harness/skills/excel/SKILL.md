---
name: excel
description: 读取工作表、新建 XLSX 或批量修改单元格。
---

通过 excel_read 核对行列后用 excel_update_cells 更新，或用 excel_create 建表。

先确认工作表、表头与单元格范围。不要将猜测的数据写入工作簿，避免用数值覆盖公式。写入后回读修改区域，说明更新的地址。
