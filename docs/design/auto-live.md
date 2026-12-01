# 自动整理：即时反馈与边写边显示

在 [auto-organize.md](auto-organize.md) 的基础上改进**体感速度**。用户原话：

> 按理来说只要输入之后就能立马进行总结才对吧，现在有点太慢了。
> 这两条路都可以做（边生成边显示、缩短停顿）。可以做个假的：对于真的需要修改的，在等待模型响应的时候、在请求之前，就先展示一下正在处理，让用户感知起来更好。

## 0. 实测：时间花在哪

在真实网关上，用同一条消息「明天去上海，9 点虹桥站集合，阿周订高铁票，预算每人 800 以内」测试流式响应：

| 模型 | 第一个思考字 | 思考结束 | 改动参数 | 完成 |
| --- | --- | --- | --- | --- |
| deepseek-v4.1-flash | 4.3 s | 22.6 s | **一次性给出**（1 个片段） | 23.2 s |
| glm-5.3-flash | 3.0 s | 15.5 s | 逐字流出（285 个片段，3.3 s） | 18.8 s |

结论：

- **大头是模型思考**，其次是网关的首字延迟。网关有时很快（整轮 4 秒），有时很慢（20 多秒），波动大。
- **边写边显示**只对会逐字流出参数的模型（glm）有明显效果。deepseek 的改动是一次性到达的，到达时也就写完了。
- 所以体感主要靠两件事：**发出后马上看到"正在处理"**，以及**分阶段告诉用户 AI 在干什么**（等你说完 → 在读 → 在想 → 在写）。
- `reasoning_effort: "low"` 网关可以接受，glm 的思考 token 从 1237 降到 67，但网关慢的时候总耗时看不出差别。先做成可选配置，上线后再对比。

## 1. 即时占位（"先假装在处理"）

发出消息后不到 300 毫秒，舞台和聊天里就要出现"正在处理"的提示，不等模型。

### 1.1 后端：判断"可能要改方案"

- 新函数 `likelyRelevant(text)`，规则判断，只用于界面提示，**不影响是否调用模型**（是否调用、改不改，仍由第 2 节的流程和模型决定）。
- 判为"可能要改"的条件：去掉空白后至少 4 个字（同预筛），并且满足下面任意一条：
  - 含数字（阿拉伯数字或「一二三…十两半」后面跟「点、号、日、月、天、人、个、元、块、位、张、晚」）。
  - 含时间词：今天、明天、后天、大后天、今晚、明早、周X、星期X、下周、这周、月底、上午、下午、晚上、中午。
  - 含安排类动词或名词：去、到、集合、见面、出发、回来、住、订、买、带、负责、分工、预算、费用、AA、改成、换成、改到、推迟、提前、取消、不去了、定了、确定。
- 只看普通消息（kind 为 user，且不是问 AI）。

### 1.2 `auto` 即时事件和房间详情里的 `RoomAuto` 增加字段

```ts
type RoomAuto = {
  enabled: boolean;
  status: "idle" | "pending" | "working" | "limit" | "unavailable";
  artifactId: string | null;          // 已有：working 时为目标作品，新建时为 null
  // 以下为新增
  phase: "waiting" | "reading" | "thinking" | "writing" | null;
  messageIds: string[];               // 这次会被整理的普通消息 id（按 seq），idle 时为 []
  likely: boolean;                    // messageIds 中是否有消息满足 likelyRelevant
  startedAt: string | null;           // working 开始的时间（ISO），用于前端显示已用秒数
};
```

- `status = "pending"` 时 `phase = "waiting"`：消息已收到，正在等大家说完（防抖中），或在等房间里的 AI 锁。
- `status = "working"` 时 `phase` 依次为：
  - `reading`：请求已发出，还没收到任何字。
  - `thinking`：收到了思考内容（reasoning）。
  - `writing`：收到了改动参数或正文。
- 其他状态 `phase = null`，`messageIds = []`，`likely = false`，`startedAt = null`。
- **每次有新的普通消息**（调度器 `notify`）都要重新广播一次 `auto`，`messageIds` 和 `likely` 随之更新。即使 status 本来就是 pending 也要广播，前端靠它在发送后立刻显示占位。
- `phase` 只在切换时广播，不要每个 token 都发。
- 实现提示：`notify(room, message)` 把消息 id 和 likely 记在内存里的任务对象上，不要在发消息的请求里查数据库。`prepare` 取到批次后，用批次里的消息 id 作为 working 的 `messageIds`。服务重启后内存清空，只影响占位提示，可以接受。
- `GET /api/rooms/:id` 返回的 `auto` 也要带新字段。

### 1.3 新即时事件 `auto.done`

每一轮整理结束时广播一次，不写时间线，不重放：

```ts
{ messageIds: string[]; outcome: "changed" | "no_change" | "failed" | "cancelled"; artifactId: string | null; versionId: string | null }
```

- `changed`：已提交版本，带 `artifactId` 和 `versionId`。`artifact.auto` 时间线消息照常写入，并且**先于** `auto.done` 发送。
- `no_change`：模型认为不用改。前端据此把占位淡出，显示「这几句没有要记进方案的」。
- `failed`：重试后仍失败，这批消息留到下次。`cancelled`：被关闭开关或服务停止打断。
- 预筛跳过的批次（太短）不发 `auto.done`。这些批次本来也不会显示占位，因为 likely 为 false。

### 1.4 前端：占位

- **舞台**：`status` 为 pending 或 working、`likely` 为 true、`messageIds` 不为空时：
  - 在文档顶部贴一张便签：「正在把「明天去上海」整理进方案…」。引用 messageIds 中最后一条消息的前 20 个字；多条时写「正在把 小林 等 3 条聊天整理进方案…」。
  - 便签右侧显示阶段文字：
    - waiting：「等大家说完」
    - reading：「AI 在读」
    - thinking：「AI 在想 · 6 秒」，秒数从 `startedAt` 起在前端每秒刷新
    - writing：「AI 在写」
  - 文档末尾放一块骨架占位：两行灰色横线，带呼吸动画，表示"这里马上会有新内容"。房间里还没有作品时，舞台显示一张幽灵纸，标题处为骨架，写着「AI 正在起草方案」。
  - `prefers-reduced-motion` 下动画静止。
- `likely` 为 false 时不放骨架和便签，只在舞台顶栏用小字显示「AI 在看新消息」，避免给出错误预期。
- **聊天**：messageIds 里的消息气泡下面加一个小墨水标记「整理中…」。收到 `auto.done` 后：
  - `changed`：标记变成「已记入 v3」，点击打开那个版本的改动。时间线里任何一张 `artifact.auto` 卡片的 messageIds 都可以推出这个标记，刷新页面后也能显示。
  - `no_change`：标记消失。如果当时舞台上有占位，便签改成「这几句没有要记进方案的」，2.5 秒后淡出。
  - `failed`：标记变成「没整理成功，下条消息会再试」，5 秒后消失。
  - `cancelled`：直接消失。

## 2. 更短的等待

- `WE_FAMILY_AUTO_IDLE_MS` 默认 **1500**（原来 3000）。
- `WE_FAMILY_AUTO_MAX_WAIT_MS` 默认 **10000**（原来 15000）。
- 停顿更短会让连续聊天被拆成更多轮，整理次数变多。`WE_FAMILY_AUTO_DAILY_LIMIT` 默认从 60 提高到 **150**。
- 整理进行中又来了新消息：照常排队，本轮结束后马上处理下一批（现有逻辑）。不打断正在进行的一轮。
- 新增可选配置 `WE_FAMILY_AUTO_REASONING_EFFORT`（`low` | `medium` | `high`，默认空，即不传）。设置后，自动整理的请求带上 `reasoning_effort`。通过 openai-compatible provider 的 providerOptions 传，provider 名是 `litellm`。只对自动整理生效，不影响问 AI。

## 3. 边写边显示

### 3.1 后端

- `runPatchEditor` 增加两个可选回调：
  - `onPhase(phase)`：在收到第一个 reasoning 片段时回调 `"thinking"`，在收到第一个参数片段（`tool-input-delta`）或正文片段时回调 `"writing"`。
  - `onPartial(patch)`：累积 submit 的参数片段，用 AI SDK 的 `parsePartialJson` 解析。能解析出对象时回调，参数为当前的半截 patch，最后一个 op 的 text 可能只写了一半。
- `applyPatch` 增加可选参数 `{ newId }`，用来生成新块 id。预览时用确定的 id：第 n 个新块为 `P` 加 7 位序号（如 `P0000003`），这样每一帧同一块的 id 不变，前端不会闪。最终提交仍然用随机 id。
- 调度器在 writing 阶段把半截 patch 应用到快照上，得到预览，**节流到每 150 毫秒最多一帧**，用即时事件 `auto.preview` 广播：

```ts
{
  artifactId: string | null;         // 新建方案时为 null
  baseVersionId: string | null;      // 预览基于的主线版本
  title: string;
  blocks: { id: string; type: BlockType; text: string }[];   // 预览的完整块列表
  newIds: string[];                  // 新增的块
  changedIds: string[];              // 原有块中内容变了的
  removedIds: string[];              // 被删除的原有块 id
  typingId: string | null;           // 最后一个 op 正在写的块（前端在它末尾显示光标）
}
```

- 半截 patch 应用失败（校验不过）时跳过这一帧，不报错。只在内容和上一帧不同时发送。
- 预览不写数据库，不进时间线，不重放。整理结束后（`auto.done`）前端丢弃预览。
- 模型一次性给出全部参数时（如 deepseek），只会有一帧或没有预览，紧接着就是正式版本。这是正常情况。

### 3.2 前端

- 收到 `auto.preview`，且用户当前在看**主线**时，舞台用预览块列表代替主线内容，只读：
  - newIds 和 changedIds 的块用现有的红色改动样式标出。
  - removedIds 对应的原块显示为删除线、淡色，留在原来的位置。按主线的块顺序插回去即可。
  - typingId 的块末尾显示闪烁的光标，reduced-motion 下不闪。
  - 顶部便签（1.4 节）此时显示「AI 在写」。
- 用户正在编辑自己的草稿时，不替换内容，只在舞台顶部显示一条小横幅「AI 正在往主线写入，写完你可以合并」。
- 新建方案时（`artifactId` 为 null）在幽灵纸上显示预览。
- 收到正式版本（`artifact.auto` 时间线消息）或 `auto.done` 后丢弃预览，回到现有的版本展示，自动打开「显示改动」（现有行为）。

## 4. 开发环境

- **假网关**（server/scripts/fake-litellm.mjs）模拟完整的阶段，方便前端调试：
  - 先发约 1 秒的 reasoning 片段。
  - 再把 submit 的参数切成小段，每段约 6 个字，间隔 40 毫秒发出。
- **前端假接口**（web/hosted/dev/mock-api.mjs）同样模拟：
  - 发消息后立刻广播 pending 的 auto 事件，likely 用简单规则判断。
  - 然后依次广播 reading、thinking、writing。
  - 每 150 毫秒发一帧逐字变长的 `auto.preview`。
  - 最后写入版本、`artifact.auto` 时间线消息和 `auto.done`。
  - 消息里含「天气」两个字时走 no_change 分支，用来测试淡出。

## 5. 测试要点

- 后端：
  - 发普通消息后立即收到 pending 的 auto 事件，带 messageIds 和 likely。likely 为 true 和 false 的样例都要覆盖。
  - 阶段依次为 reading、thinking、writing。
  - `auto.preview` 节流，新块的 id 稳定，typingId 正确。
  - 四种 `auto.done` 结果都要覆盖；changed 时先发 `artifact.auto`。
  - 预筛跳过时不发 `auto.done`。
  - `WE_FAMILY_AUTO_REASONING_EFFORT` 只出现在自动整理的请求里。
  - 新的默认值。
- 前端：在假接口上走一遍 likely 和非 likely、changed、no_change、failed，以及在草稿视图里收到预览的情况。在窄屏和手机舞台页上也要正常显示。
