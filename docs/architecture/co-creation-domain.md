# M0 双人共创领域契约

> 本文记录 M0 时点，表中的旧权限与缺口不代表当前实现。现行权限和公共投影见 [M5.5 多人共创](../validation/m5-multiplayer.md)：作品采用仅房主可执行并校验 CAS，私人 Run 关联不进入公共 Artifact 事件，公开创作任务已接入快照和持久重连。固定引用、历史接续与人工合并见 [M5.5.1 版本协作](../validation/m5-version-workflow.md)。M0 原始调查保留供历史追溯。

2026-12-02核验，基线f3e8c63，M0-27～31。[本批验收与Gate](../validation/m0-final-gate.md)。这是现有领域事实、Run引用契约及MVP约束，不把后续Task/Artifact服务当作当前能力。

## 真实对象与事实源

| 概念 | 当前事实源/真实函数 | 已有语义与缺失 |
| --- | --- | --- |
| 共享空间 | rooms；rooms.mjs:create/requireMember | public Room；name是主题，不能冒充结构化目标或验收标准 |
| 房间成员/角色 | members；requireMember/requireWriter/requireOwner | owner/editor/viewer；所有房间访问重查当前成员，私人Room只允许owner |
| 个人聊天 | rooms.private_chat=1且不在room_workbenches | 账号独占，消息分支头model_head_id/model_branch_rev；不是公共时间线 |
| 房间私人工作区 | room_workbenches(room_id,user_id,chat_id) | 一个成员一个独立private Room，使用线性消息，不等于Local workspace.sqlite |
| 作品及版本 | messages(kind=ai,purpose=operation,status=done)；room-content.mjs:work/workRootId/versionTree | result.id是版本；请求消息data.baseId为父版本，递归得到根；artifactId采用根版本id作为当前映射，无独立Artifact表 |
| 候选 | 同根未被room_confirmations选中的已完成版本 | 并行候选保留；stage只展示采用版和最新提案，详情最多50版，stage不等于全部历史 |
| 当前采用 | room_confirmations(room_id,message_id,work_root,confirmed_by)；record/removeConfirmation | 同根删除旧记录再插新记录，事务内写work.adopted事件；没有expectedHead/CAS，两个旧快照采用均可能成功 |
| 共同决策 | room_confirmations(work_root为空)+对应讨论消息；notes | 有人工确认事实，没有结构化Goal实体/目标revision；确认事项不是Task |
| 请求/生成状态 | messages(reply_to/client_id/purpose/status/data)；ai.post/reserveReply/finish | 可追溯触发和生成结果；operation只是一类旧请求，不是持久Task的状态/分工/验收 |
| 贡献 | 原请求与结果author_id、reply_to、data.baseId、提交事件、confirmed_by、自动总结sourceMessages | 用户身份可追溯；现有origin=manual含成员发起AI生成，不是“全部人工作品”；无独立贡献账本或多人归因权重 |
| 自动总结 | auto-summary.mjs:prepare/commit；rooms.auto_seq、messages.data.origin=auto | 独立模型链路，创建版本并自动采用，以owner写归因；与“AI只有提案权”存在已知差距 |
| 公共游标 | rooms.seq / messages.rev；messages.replay、events.subscribe | 当前消息行快照回放，非不可变业务事件日志，delta/edit/auto无持久游标 |
| 执行审计 | agent_runs/steps/tool_calls/events/checkpoints | 独立Harness内部状态，Run seq不等于Room seq；尚未接入产品生成，不拥有作品采用权 |

未来Task事实源目前为**缺失**；taskId只预留可选UUID契约，当前Hosted入口不得伪造Task记录。后续阶段按清单引入真实任务服务时才增加任务表/状态和引用校验。当前不为“完成M0”建立空表，也不将消息purpose当作完整任务领域。

## 权限矩阵

均基于`hosted/rooms.mjs`、`room-routes.mjs`、`room-content.mjs`、`events.mjs`和实际HTTP/SSE测试。全站管理员身份不授予其他成员私人工作区访问权。

| 行为 | owner | editor | viewer | 非成员/已离开 |
| --- | --- | --- | --- | --- |
| 公共历史、SSE、作品/已绑定附件、导出 | 允许 | 允许 | 允许 | 403；私人不存在/非本人为404 |
| 新公共消息/显式AI/候选发布/采用与撤销 | 允许 | 允许 | 403 | 403 |
| 停止/重试公共AI | 所有回复且仍可写 | 仅自己发起且仍可写 | 403 | 403 |
| 创建编辑邀请 | 允许 | 允许编辑邀请，不能创建viewer邀请 | 403 | 403 |
| 改角色、移除其他人、房间设置与auto开关 | 允许 | 403 | 403 | 403 |
| 主动离开 | 房主不能直接离开 | 允许 | 允许 | 不适用 |
| 打开自己的房间工作区 | 允许 | 允许 | 当前也允许打开；写权限另由私人Room入口判断 | 父房间入口403 |
| 读取别人的私人聊天/工作区/SSE | 404，无房主特权 | 404 | 404 | 404 |
| 原成员已开始的生成 | **现状缺口：并非每步/提交前重验成员，移除后仍可能完成公共候选** | 同左 | 不适用 | 不代表仍有权发新请求 |

离开/移除会events.kick并发送revoked后关闭该房间连接；历史贡献和采用记录保留。当前私人工作区是独立私人Room，用户被移除父房间后，已知chatId仍可按私人Room所有权访问（本批HTTP实测）；这不意味着仍可读父房间或重新发布。父房间撤权是否冻结该私人副本须在后续领域策略中明确，当前不自动销毁草稿。

## 双人真实调用链

```mermaid
sequenceDiagram
  participant A as 成员甲
  participant H as Hosted HTTP/领域服务
  participant D as SQLite
  participant B as 成员乙
  participant M as 现有AI执行链
  A->>H: 开房/邀请
  B->>H: 接受邀请（独立会话）
  H->>D: rooms/members/加入系统消息
  A->>H: POST workbench
  H->>D: room_workbenches(room,甲) → 私人chat
  A->>M: 私人chat生成草稿
  B->>H: 读甲chat或事件
  H-->>B: 404
  A->>H: 发布草稿/文本为共享版本
  H->>D: 请求+版本+work.submitted事务
  H-->>B: 公共Room SSE
  A->>H: 采用根版本
  H->>D: confirmations+work.adopted事务
  par 同基线两人生成
    A->>M: operations(baseId=旧版)
    B->>M: operations(baseId=同一旧版)
  end
  M->>D: 分别保存候选/真实发起者
  H-->>A: 两条结果
  H-->>B: 两条结果
  A->>H: 采用候选甲（旧快照）
  B->>H: 采用候选乙（旧快照）
  H->>D: 当前均可提交，最后提交的成为head
  Note over A,D: 缺少采用CAS；候选正文仍分别保留
  B->>H: 断线后Last-Event-ID重连
  H->>D: 仅该公共Room的rev后当前消息行
  H-->>B: 补读+活动快照
  A->>H: 移除乙
  H->>D: 删除membership，保留贡献
  H-->>B: revoked并断流，后续访问403
```

具体既有模型、技能、额度、Workspace/Local链路见[现状调用链](current-flow.md)。本批回归走真实HTTP、会话、SSE、存储和本机模拟模型，没有用Harness替换旧执行器。

## Run业务引用契约

复用`server/src/harness/schemas/contracts.mjs`中的RunInput/Scope与Run.actorId，不增加平行DTO。

| 字段 | 当前绑定与约束 | 可信来源 |
| --- | --- | --- |
| Run.actorId | 发起者，与AI执行者、采用者分开；客户端不能在RunInput声明actorId | 已认证会话；createRun的可信context |
| scope.sessionId | 公开路径是公共Room id；私人工作区是其chat_id；Local/个人路径沿用各自会话 | 应用先核实会话归属与当前权限 |
| scope.visibility | room或private；私人子Run不能扩大到公共，变更actor/session/room需另建授权根Run | 路径/领域策略，不按客户端声明开放可见性 |
| scope.roomId | 公共Room id；房间私人工作区可引用父Room，仍visibility=private；独立个人/Local可省略 | 公共路由或已验证room_workbenches关联 |
| scope.roomContextRevision | 使用公开父Room的rooms.seq作为组装时水位，和roomId成对；公共Run必须同时提供 | 服务端读取，不接受客户端增造；不是Run.version、权限版本或作品head |
| taskId | 可选UUID，仅引用已有且授权的Task；当前Hosted无Task事实源，正常绑定省略 | 后续真实任务服务；当前不制造虚假任务 |
| artifactId | 当前映射为作品版本树根id | 同房间授权查询递归workRootId；不能把任意版本或私人消息当根 |
| baseVersionId | 可选具体版本；若有必须带artifactId；版本须属于同Room、同作品根且已完成 | 同房间work/workRootId核对；不可据此改变采用版 |
| clientRequestId | 按actor/session隔离的幂等键 | 原客户端提交编号经格式验证，不能代替权限 |

M0契约收紧了private工作区携带roomId却不带水位、或无roomId却携带水位的歧义输入；已有独立私人Scope保持可用。当前Harness未投产/自动迁移，既有HTTP DTO不变，不修改用户数据库或增加静默fallback。

schema验证的是形状，不证明外键存在或权限。应用适配器必须在同一个一致性读取边界组装明确白名单、核对成员/session/根版本；真正写业务前再验当前权限及采用head。即便提交的roomContextRevision仍有效，也不能沿用它跳过撤权检查。若需持久化精确模型上下文，应保存授权后的明确快照；仅水位不能重建旧房间状态，因为当前消息可更新且没有完整业务事件日志。

自动化以真实HTTP创建房间、成员、工作区、根版本和后继版本，再将这些真实引用交给createRun+SQLite Repository，读回Run/created事件保持一致；同时断言Run创建不改变messages、rooms.seq或confirmations。该测试是M0契约消费者，未新增生产Runtime入口；测试策略不代表公共Room可直接读取全部Run输入。公共结果/私人提示词/工具参数仍须由独立可见性投影控制。

## MVP核心不变量与当前差距

| 不变量 | MVP约束 | 当前证据/状态 |
| --- | --- | --- |
| 公共历史不被个人改写 | 个人分支/重试/草稿不能改变其他成员已经看到的公共内容；必要修订追加可追溯版本 | 公私Room和树分离，基线验证原作品正文保留；当前消息状态行可更新，不是不可变公共事件日志 |
| 候选不可静默覆盖 | 同基线两人生成各得新版本，重试幂等，保留来源与基线 | 双人模拟模型回归、独立手工候选均通过；stage显示限制不等于删除候选 |
| 授权采用 | Run/AI只产候选；当前授权成员经领域服务，带expected head/revision原子采用，失败明确冲突 | 入口角色检查通过；**现有无采用CAS，自动总结会自动采用**。M0记录缺口，后续采用契约必须补齐 |
| 贡献可追溯 | 发起人、AI执行/配置、版本父引用、采用人分开记录；离开不抹除历史 | 原author_id/reply_to/baseId/confirmed_by保留；完整多方贡献账本尚缺，auto归因粗糙 |
| 房间与私人上下文隔离 | 私人输入、工具参数、推理、密钥不能因关联房间而广播；公开贡献经明确发布 | 双人私人404/公共模型不含私人标记；Run存储授权/安全观测测试通过；生产Harness公共投影仍未接入 |
| 撤权与共享状态收敛 | 断流后无新权，写前重验；重连从公共事实源补读，不能混用Run和Room游标 | 断流/新请求拒绝/补读通过；**旧在途生成不逐步重验**，当前SSE为当前行回放而非完整事件日志 |

本阶段验收的是契约和真实回归基线，标注差距不是放宽MVP不变量。上述缺口在实现对应领域能力的阶段必须修复后才能通过相应产品Gate；M0结束不等于多人MVP已可发布。

## 复用与下一阶段边界

保留消息树、版本根、confirmations、成员、工作区、原SSE和模型链；不引入版本管理框架或Agent框架。已核对[Git官方工作流源码](https://github.com/git/git/blob/master/Documentation/gitworkflows.adoc)与[官方说明](https://git-scm.com/docs/gitworkflows)中小变更/贡献集成原则；这里只借鉴“保留候选、显式采用”的概念，不把SQLite事务当作Git，也不直接引入Git存储。SQLite写事务串行化可保证原子性，却不会自动识别旧业务快照冲突，依据[官方隔离文档](https://www.sqlite.org/isolation.html)及实际双采用测试。

M1仍需显式安排：现有模型调用适配、RunManager/执行循环、旧协议Adapter、Hosted个人入口迁移、再接一个明确@AI房间切片。M1-15/G1-4才验证真实新旧路径同输入对比及回退无重复执行。M0不实现这些路径，也不提前改变采用或自动总结行为。
