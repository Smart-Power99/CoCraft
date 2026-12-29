import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { textOf } from "./projection.ts";

// Derive the next design check from the current run, including replayed steering.
// Never persist orchestration hints or use a skill read as evidence of a website visit.
export function designHint(
  messages: readonly AgentMessage[],
  tools: ReadonlySet<string>,
  html: boolean,
) {
  const requests = messages.flatMap((m, i) =>
    m.role === "user" ? [{ i, text: textOf(m.content) }] : [],
  );
  const latest = requests.at(-1);
  if (
    !latest ||
    (!tools.has("text_create") &&
      !tools.has("write") &&
      !tools.has("text_replace") &&
      !tools.has("edit"))
  )
    return "";
  const brief = requests.map((r) => r.text).join("\n");
  const design =
    html ||
    (/制作|做|写|生成|设计|开发|改|创建|搭建|还原|仿照|复刻|build|create|design/i.test(brief) &&
      /网页|网站|落地页|交互页|原型|界面|页面|单页|html|landing page|web ?site|UI设计/i.test(
        brief,
      ));
  if (
    !design ||
    /^(?:只|仅|就|单纯)(?:要|需|想)?(?:改|换|替换|调整).{0,30}(?:字|颜色|标题|文案|时间|日期)/.test(
      latest.text.trim(),
    )
  )
    return "";
  const results = messages.flatMap((m, i) =>
    m.role === "toolResult" ? [{ i, name: m.toolName, ok: !m.isError }] : [],
  );
  const write = results.findLast((r) => /^(text_create|text_replace|edit|write)$/.test(r.name));
  const supplement = requests.length > 1 && messages.at(-1)?.role === "user";
  const steer = supplement
    ? "先核对最新补充与现有成果的差异，保留仍适用的约束，只改受影响部分并复测。"
    : "";
  const ref = requests.findLast(
    (r) =>
      /参考|仿照|借鉴|参照|模仿|对照|复刻|inspired by|open[ -]?vetta.{0,6}(?:式|风格|一样)/i.test(
        r.text,
      ) &&
      /https?:\/\/|官网|参考网站|参考网页|站点|open[ -]?vetta|[a-z0-9-]+\.(com|org|net|cn|io|ai|dev)\b/i.test(
        r.text,
      ),
  );
  const web = ref && results.findLast((r) => r.i > ref.i && r.name === "web_read");
  const search = ref && results.findLast((r) => r.i > ref.i && r.name === "web_search");
  const offline =
    /(不|别|禁止|无需|不要)(再|用)?(联网|上网|搜索|访问|浏览|打开)|离线|仅用附件|只看截图|仅参考截图|只参考附件|do not browse/i.test(
      brief,
    );
  const plan =
    tools.has("update_tasks") &&
    !results.some((r) => r.name === "update_tasks") &&
    (ref || /多页|多屏|多章节|交互|看板|仪表盘|多步骤/.test(brief))
      ? "复杂工作用 update_tasks 维护简短可验收步骤，按实际进展更新。"
      : "";
  if (
    ref &&
    !offline &&
    !web &&
    tools.has("web_read") &&
    (!write || ref.i > write.i) &&
    !search &&
    !/https:\/\//i.test(ref.text) &&
    tools.has("web_search")
  )
    return (
      steer +
      plan +
      "有明确公开产品名时，先用 web_search 仅搜索该产品官网，不发送业务内容。找到后用 web_read 读原文，再确定设计方向。"
    );
  if (
    ref &&
    !offline &&
    !web &&
    tools.has("web_read") &&
    (!write || ref.i > write.i) &&
    (!search || search.ok)
  )
    return (
      steer +
      plan +
      "先用 web_read 读取用户指定或已确认的公开 HTTPS 参考页，再决定版式。技能文档和搜索摘要不能代替原网页。仅访问获准公开地址，不猜网址，不转发敏感参数。"
    );
  const evidence = !ref
    ? ""
    : web?.ok
      ? "依据实际可见的参考内容指出两处可迁移的设计选择。静态正文不能证明视觉布局或动效。"
      : "若网页受限、未读取或用户禁止联网，说明参考范围，使用已有材料，不重试被拒请求。";
  if (write && write.i > latest.i) {
    if (!write.ok)
      return "根据写入或检查错误定位原因，只修复相关部分，保留验收断言，不重复被拒操作。";
    const read = results.some(
      (r) => r.ok && r.i > write.i && /^(read_attachment|read|view_attachment)$/.test(r.name),
    );
    return (
      evidence +
      (read
        ? "对照用户要求和最新补充核验实际结果。仅在发现具体缺陷时局部修订并复测，否则交付，简要说明检查范围。"
        : "检查刚生成版本的实际返回。未覆盖核心路径时按可用工具回读最新版本，核对桌面和窄屏、主操作与状态变化。发现问题再修订，禁止虚报截图或交互测试。")
    );
  }
  return (
    steer +
    plan +
    evidence +
    "设计网页时先明确受众、核心操作和内容顺序，再确定字号层级、主视觉和交互反馈。复杂任务动手前用一句话说明关键取舍。复用现有设计体系，修改已有文件先读最新版。工具支持 checks 时用真实操作和结果断言覆盖主流程。简单修改直接完成。"
  );
}
