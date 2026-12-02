import { useState } from "react";
import { formatErrorMessage } from "../lib/validation";

type RoomConcurrencySettingProps = {
  value: number;
  max: number;
  canEdit: boolean;
  onChange: (next: number) => Promise<void>;
};

export function RoomConcurrencySetting({
  value,
  max,
  canEdit,
  onChange,
}: RoomConcurrencySettingProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const safeMax = Math.max(1, max);
  const safeValue = Math.min(safeMax, Math.max(1, value));

  async function step(delta: -1 | 1) {
    if (!canEdit || busy) return;
    const next = Math.min(safeMax, Math.max(1, safeValue + delta));
    if (next === safeValue) return;
    setBusy(true);
    setError(null);
    try {
      await onChange(next);
    } catch (cause) {
      setError(formatErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="room-concurrency-card ll-edge" aria-label="AI 同时回答数">
      <div className="room-concurrency-card__row">
        <span className="room-concurrency-card__title">AI 同时回答数</span>
        {canEdit ? (
          <div className="room-concurrency-stepper" role="group" aria-label="调整 AI 同时回答数">
            <button
              type="button"
              className="room-concurrency-stepper__btn"
              aria-label="减少 AI 同时回答数"
              disabled={busy || safeValue <= 1}
              onClick={() => void step(-1)}
            >
              −
            </button>
            <span className="room-concurrency-stepper__num ll-num" aria-live="polite">
              {safeValue}
            </span>
            <button
              type="button"
              className="room-concurrency-stepper__btn"
              aria-label="增加 AI 同时回答数"
              disabled={busy || safeValue >= safeMax}
              onClick={() => void step(1)}
            >
              +
            </button>
          </div>
        ) : (
          <span className="room-concurrency-card__value ll-num">最多 {safeValue} 个</span>
        )}
      </div>
      <p className="room-concurrency-card__hint">
        {canEdit ? `数字越大越费额度（范围 1–${safeMax}）` : "数字越大越费额度 · 仅房主可调整"}
      </p>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
