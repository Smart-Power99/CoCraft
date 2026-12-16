import { useState } from "react";
import type { UserQuestions } from "@cocraft/protocol";
import { RadioButtonBase } from "./garden/Radio.tsx";
import { ArrowRight, ChevronLeft, PencilLine } from "lucide-react";
import { api, describeError } from "../api.ts";
import type { ToolStep } from "../conversation.ts";
import { cx } from "../ui.tsx";

function valid(value: unknown): value is UserQuestions {
  if (!value || typeof value !== "object" || !("questions" in value)) return false;
  const list = value.questions;
  return (
    Array.isArray(list) &&
    list.length > 0 &&
    list.length <= 3 &&
    list.every(
      (item: unknown) =>
        !!item &&
        typeof item === "object" &&
        "question" in item &&
        typeof item.question === "string" &&
        (!("options" in item) ||
          (Array.isArray(item.options) &&
            item.options.length <= 4 &&
            item.options.every((o) => typeof o === "string"))),
    )
  );
}

export function QuestionCard({ runId, tool }: { runId: string; tool: ToolStep }) {
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<string[]>([]);
  const [choices, setChoices] = useState<number[]>([]);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!valid(tool.args)) return <p role="status">正在检查问题格式…</p>;
  const { questions } = tool.args;
  const item = questions[index]!;
  const options = item.options ?? [];
  const value = answers[index] ?? "";
  const custom = !options.length || choices[index] === -1;
  const isOther = (label: string) => /^(?:其他|其它|other)(?:[，、：:（(\s]|$)/i.test(label);
  const hasOther = options.some(isOther);
  const last = index === questions.length - 1;
  const update = (text: string, choice = -1) => {
    const selected = choices.slice();
    selected[index] = choice;
    setChoices(selected);
    const next = answers.slice();
    next[index] = text;
    setAnswers(next);
    setError("");
  };
  const submit = async () => {
    if (busy || !value.trim()) return;
    if (review && questions.some((_, i) => !answers[i]?.trim())) return;
    if (!review && !last) {
      setIndex(index + 1);
      return;
    }
    if (questions.length > 1 && !review) {
      setReview(true);
      return;
    }
    setError("");
    setBusy(true);
    try {
      await api.answer(runId, { toolCallId: tool.id, answers });
    } catch (e) {
      setError(describeError(e));
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="question-panel w-full max-w-[520px] self-start rounded-2xl border border-line bg-panel px-3 py-2.5 shadow-[0_2px_8px_#00000004]"
    >
      <fieldset disabled={busy} className="min-w-0">
        <legend className="w-full px-1 py-1">
          <span className="flex items-start gap-3">
            <span className="min-w-0 flex-1 text-sm leading-5 font-medium break-words">
              {review ? "核对回答" : item.question}
            </span>
            {!review && questions.length > 1 && (
              <span className="shrink-0 text-[11px] leading-5 text-muted tabular-nums">
                {index + 1} / {questions.length}
              </span>
            )}
          </span>
        </legend>
        {review ? (
          <ol>
            {questions.map((q, i) => (
              <li key={i}>
                <button
                  type="button"
                  className="answer-review"
                  onClick={() => {
                    setIndex(i);
                    setReview(false);
                  }}
                >
                  <span>{q.question}</span>
                  <strong>{answers[i]}</strong>
                  <PencilLine size={15} aria-label="修改回答" />
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <>
            <div className="grid" role="radiogroup" aria-label={item.question}>
              {options.map((option, i) => {
                const other = isOther(option);
                const selected = other ? custom : choices[index] === i;
                return (
                  <label key={i} className={cx("choice", selected && "selected")}>
                    <input
                      type="radio"
                      className="sr-only"
                      name="choice"
                      checked={selected}
                      onChange={() => (other ? update(custom ? value : "") : update(option, i))}
                    />
                    <RadioButtonBase isSelected={selected} />
                    <span className="min-w-0 break-words">{other ? "其他" : option}</span>
                  </label>
                );
              })}
            </div>
            {custom && (
              <textarea
                autoFocus={!!options.length}
                key={index}
                aria-label="自定义回答"
                placeholder="输入回答…"
                rows={1}
                maxLength={2000}
                value={value}
                onChange={(e) => update(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.shiftKey) {
                    e.preventDefault();
                    void submit();
                  }
                }}
                className="mt-1.5 max-h-28 w-full resize-none rounded-lg bg-hover px-2.5 py-2 text-[13px] leading-5 outline-none [field-sizing:content] focus:ring-1 focus:ring-line"
              />
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
        <div className="mt-1.5 flex items-center gap-2 text-xs text-muted">
          {!review && index > 0 && (
            <button
              type="button"
              aria-label="上一题"
              title="上一题"
              className="grid size-7 cursor-pointer place-items-center rounded-full hover:bg-hover"
              onClick={() => setIndex(index - 1)}
            >
              <ChevronLeft size={15} />
            </button>
          )}
          {!review && !custom && !hasOther && (
            <button
              type="button"
              className="flex h-7 cursor-pointer items-center gap-1.5 px-1 hover:text-fg"
              onClick={() => update("")}
            >
              <PencilLine size={13} />
              自己填写
            </button>
          )}
          <button
            disabled={!value.trim()}
            title="等待回答，30 分钟后停止"
            className="primary-action ml-auto flex h-9 cursor-pointer items-center gap-1 rounded-full bg-fg px-3 text-xs text-bg transition-colors disabled:cursor-default disabled:bg-hover disabled:text-muted"
          >
            {busy
              ? "提交中"
              : review || questions.length === 1
                ? "提交回答"
                : last
                  ? "核对回答"
                  : "下一题"}
            <ArrowRight size={13} />
          </button>
        </div>
      </fieldset>
    </form>
  );
}
