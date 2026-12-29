import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown } from "lucide-react";
import { useState } from "react";
import type { ApprovalMode } from "@cocraft/protocol";

export const modes = {
  ask: ["请求批准", "联网、调用外部工具或产生额外费用前询问"],
  auto: ["帮我批准", "仅在有风险或用途不明时询问"],
  full: ["完全访问权限", "下一轮免审批，可能产生费用或修改数据"],
} as const;

export function ApprovalPicker({
  value,
  onChange,
  disabled,
}: {
  value: ApprovalMode;
  onChange: (mode: ApprovalMode) => void;
  disabled: boolean;
}) {
  const [help, setHelp] = useState(false);
  const title = modes[value][0];
  return (
    <Menu.Root
      onOpenChange={(open) => {
        if (!open) setHelp(false);
      }}
    >
      <Menu.Trigger
        aria-label={"审批模式：" + title}
        title={title}
        className="cc-approval"
        disabled={disabled}
        style={{
          height: 32,
          borderRadius: 16,
          fontSize: 13,
          fontWeight: 500,
          whiteSpace: "nowrap",
          padding: "0 6px",
          flexShrink: 0,
          cursor: disabled ? "default" : "pointer",
          color: value === "full" ? "var(--danger)" : "var(--theme-text-secondary)",
          opacity: disabled ? 0.62 : 1,
        }}
      >
        {value === "full" ? "完全访问" : title}
        <ChevronDown size={12} aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          className="z-50"
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={10}
        >
          <Menu.Popup
            aria-label="审批模式"
            className="w-[min(336px,calc(100vw-20px))] max-h-[var(--available-height)] overflow-auto overscroll-contain rounded-2xl border border-line bg-panel p-1.5 text-fg shadow-lift !outline-none"
          >
            <div className="flex items-center justify-between gap-2 px-2.5 pt-1.5 pb-1 text-[13px] text-muted">
              <span>如何批准 CoCraft 的操作？</span>
              <Menu.Item
                closeOnClick={false}
                onClick={() => setHelp(!help)}
                className="shrink-0 cursor-pointer underline underline-offset-2 outline-none data-[highlighted]:text-fg"
              >
                {help ? "收起" : "了解更多"}
              </Menu.Item>
            </div>
            {help && (
              <p className="mx-2.5 mb-1 rounded-xl bg-chip p-2.5 text-xs leading-5 text-muted">
                仅适用于已启用的工具。只读、仅会话和沙箱限制始终生效，不能访问电脑上的任意文件。帮我批准会自动处理同模型低风险分工、联网、生图和低风险
                MCP
                调用，可能产生费用。跨模型分工、文件复核和恢复任务中的外部操作仍需确认。前两档按账号保存在本机，完全访问仅限下一轮。
              </p>
            )}
            <Menu.RadioGroup value={value} onValueChange={(v) => onChange(v as ApprovalMode)}>
              {(Object.keys(modes) as ApprovalMode[]).map((mode) => (
                <Menu.RadioItem
                  key={mode}
                  value={mode}
                  className={
                    "flex cursor-pointer items-center gap-1 rounded-xl px-2.5 py-1.5 text-sm outline-none data-[highlighted]:bg-hover " +
                    (mode === "full" ? "text-[#b44514] dark:text-[#ff965f]" : "")
                  }
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{modes[mode][0]}</span>
                    <span
                      className={
                        "block text-[13px] leading-5 " + (mode === "full" ? "" : "text-muted")
                      }
                    >
                      {modes[mode][1]}
                    </span>
                  </span>
                  <Menu.RadioItemIndicator>
                    <Check size={16} />
                  </Menu.RadioItemIndicator>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
