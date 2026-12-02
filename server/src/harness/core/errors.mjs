import { randomUUID } from "node:crypto";
import { HarnessErrorData } from "../schemas/contracts.mjs";

const errors = {
  invalid_input: [false, "运行输入格式无效"],
  forbidden: [false, "没有执行此操作的权限"],
  not_found: [false, "没有找到这项运行"],
  conflict: [true, "运行状态已更新，请刷新后重试"],
  cancelled: [false, "运行已取消"],
  model_error: [true, "模型未能完成请求，请稍后重试"],
  internal_error: [false, "服务暂时无法处理请求"],
  invalid_transition: [false, "当前状态不允许这个操作"],
  resume_not_ready: [false, "恢复条件尚未满足"],
  approval_expired: [false, "审批已过期，运行已终止"],
  approval_denied: [false, "审批未通过，运行已终止"],
  budget_exceeded: [false, "没有足够的已授权预算，运行已终止"],
  external_failed: [false, "外部任务失败，运行已终止"],
  cancellation_failed: [false, "未能确认取消，运行已失败"],
  storage_busy: [true, "存储暂时繁忙，请稍后重试"],
  event_gap: [true, "运行事件不完整，请从已确认位置重新读取"],
  event_conflict: [false, "运行事件内容冲突，请重新加载并检查记录"],
  sensitive_data: [false, "内容包含不可持久化的凭据字段或已知密钥"],
};

export class HarnessError extends Error {
  constructor(code, { traceId = randomUUID(), cause } = {}) {
    const [retryable, userMessage] = Object.hasOwn(errors, code) ? errors[code] : errors.internal_error;
    super(userMessage, { cause });
    this.name = "HarnessError";
    const data = HarnessErrorData.parse({
      code: Object.hasOwn(errors, code) ? code : "internal_error", retryable, userMessage, traceId,
    });
    Object.assign(this, data);
  }

  toJSON() {
    return { code: this.code, retryable: this.retryable, userMessage: this.userMessage };
  }
}

export function publicError(error) {
  // Project only allowlisted messages; upstream Error/cause may contain credentials.
  return (error instanceof HarnessError ? new HarnessError(error.code) : new HarnessError("internal_error")).toJSON();
}
