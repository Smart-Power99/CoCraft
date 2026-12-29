import { useEffect, useRef, type ReactNode } from "react";
import { MessageCircle, UsersRound, X } from "lucide-react";
import { GlassCard } from "../../vendor/leibox/components/liquid-glass/glass-card";
import { GlassButton } from "../../vendor/leibox/components/liquid-glass/glass-button";
import { ChoiceStrip } from "../components/ChoiceStrip.tsx";
export { GlassSlideToConfirm } from "../../vendor/leibox/components/liquid-glass/glass-slide-to-confirm";
export { GlassBadge } from "../../vendor/leibox/components/liquid-glass/glass-badge";
export { GlassCard as Pane, GlassButton as Button };
export function Icon({
  label,
  children,
  act,
  disabled,
}: {
  label: string;
  children: ReactNode;
  act: () => void;
  disabled?: boolean;
}) {
  return (
    <GlassButton
      size="sm"
      pull={false}
      className="ccIcon"
      title={label}
      aria-label={label}
      onClick={act}
      disabled={disabled}
    >
      {children}
    </GlassButton>
  );
}
export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <GlassCard tint={0.93} className="ccModalSurface">
        <div className="ccModal">
          <div className="bar">
            <strong>{title}</strong>
            <Icon label="关闭" act={close}>
              <X />
            </Icon>
          </div>
          {children}
        </div>
      </GlassCard>
    </dialog>
  );
}
export function Tabs({
  mode,
  set,
  count,
}: {
  count: number;
  mode: string;
  set: (v: string) => void;
}) {
  return (
    <ChoiceStrip
      label="房间讨论"
      className="ccTabs"
      value={mode}
      onSelect={set}
      items={[
        { id: "群聊", label: "群聊", icon: <MessageCircle /> },
        { id: "成员", label: "成员", icon: <UsersRound />, count },
      ]}
    />
  );
}
