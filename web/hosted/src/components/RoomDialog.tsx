import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function Dialog({ title, className = "", onClose, children }: { title: string; className?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(<dialog className={`room-content-dialog${className ? ` ${className}` : ""}`} aria-label={title} ref={ref}
    onClick={event => { if (event.target === ref.current) onClose(); }}
    onCancel={event => {
      event.preventDefault();
      onClose();
    }}>
    <header className="room-content-dialog__head">
      <h2>{title}</h2>
      <button type="button" aria-label="关闭" className="icon-btn" onClick={onClose}>×</button>
    </header>
    <div className="room-content-dialog__body">{children}</div>
  </dialog>, document.body);
}
