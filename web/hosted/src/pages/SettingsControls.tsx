import { ChevronDown, LoaderCircle, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export function SettingsDisclosure({ title, description, initiallyOpen = false, children }: {
  title: string; description?: string; initiallyOpen?: boolean; children: ReactNode;
}) {
  const [loaded, setLoaded] = useState(initiallyOpen);
  return <details className="settings-disclosure" open={initiallyOpen || undefined}
    onToggle={event => { if (event.currentTarget.open) setLoaded(true); }}>
    <summary className="settings-row">
      <span><strong>{title}</strong>{description && <span className="field__hint">{description}</span>}</span>
      <ChevronDown size={16} aria-hidden="true" />
    </summary>
    {loaded && <div className="settings-disclosure__body">{children}</div>}
  </details>;
}

export type SettingsMessage = { error: boolean; text: string };

export function SettingsFeedback({ message }: { message?: SettingsMessage | null }) {
  return message ? <p className="settings-feedback" data-error={message.error}
    role={message.error ? "alert" : "status"}>{message.text}</p> : null;
}

export function SettingsLoading({ label }: { label: string }) {
  return <div className="settings-skeleton" role="status">
    <span className="sr-only">{label}</span>
    <span aria-hidden="true" /><span aria-hidden="true" />
  </div>;
}

export function SettingsSwitch({ label, checked, pending, disabled, onChange }: {
  label: string; checked: boolean; pending?: boolean; disabled?: boolean; onChange: () => void;
}) {
  return <button type="button" className="settings-switch" role="switch" aria-label={label}
    aria-checked={checked} aria-busy={pending || undefined} disabled={disabled} onClick={onChange}>
    <span className="settings-switch__track" aria-hidden="true"><span>
      {pending && <LoaderCircle size={10} />}
    </span></span>
  </button>;
}

export function SettingsDialog({ title, detail, dirty, busy, onClose, actions, children }: {
  title: string; detail?: boolean; dirty?: boolean; busy?: boolean; onClose: () => void; actions?: ReactNode; children: ReactNode;
}) {
  const [confirming, setConfirming] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const confirmId = useId();

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    element.querySelector<HTMLElement>("[data-settings-autofocus]")?.focus();
    return () => element.close();
  }, []);

  useLayoutEffect(() => {
    if (confirming) keep.current?.focus();
  }, [confirming]);

  function requestClose() {
    if (busy) return;
    if (dirty) setConfirming(true);
    else onClose();
  }

  return <dialog ref={dialog} className={`settings-dialog${detail ? " settings-dialog--detail" : ""}`}
    aria-labelledby={titleId} onCancel={event => {
      event.preventDefault();
      if (confirming) setConfirming(false);
      else requestClose();
    }}>
    <header className="settings-dialog__head">
      <h2 id={titleId}>{title}</h2>
      <button type="button" className="icon-btn" aria-label="关闭" disabled={busy}
        onClick={requestClose}><X size={17} aria-hidden="true" /></button>
    </header>
    <div className="settings-dialog__body" inert={confirming}>
      {children}
      {actions && <div className="settings-footer settings-dialog__actions">
        {dirty !== undefined && <button type="button" className="btn btn--ghost" disabled={busy} onClick={requestClose}>取消</button>}
        {actions}
      </div>}
    </div>
    {confirming && <div className="settings-dialog__confirm">
      <p id={confirmId}>更改尚未保存。要放弃这些更改吗？</p>
      <div className="settings-row-actions">
        <button ref={keep} type="button" className="btn btn--secondary" aria-describedby={confirmId}
          onClick={() => { setConfirming(false); dialog.current?.querySelector<HTMLElement>(".settings-dialog__head button")?.focus(); }}>继续编辑</button>
        <button type="button" className="btn btn--danger-outline" onClick={onClose}>放弃更改</button>
      </div>
    </div>}
  </dialog>;
}
