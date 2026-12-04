"use client";

import { useEffect, useRef } from "react";
import styles from "./code-input.module.css";

export const CODE_LENGTH = 6;

type CodeInputProps = {
  /** Id of the first box, so the form's visible label stays attached to it. */
  id: string;
  /** The code so far, owned by the parent form (other steps share it). */
  value: string;
  onChange: (next: string) => void;
  /** Fired the moment the boxes hold a complete code. */
  onComplete?: (code: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  success?: boolean;
  /** Increment to replay the error shake (a wrong code was rejected). */
  shakeKey?: number;
  /** Accessible name for the group of boxes. */
  groupLabel: string;
  describedBy?: string;
  autoFocus?: boolean;
};

/**
 * Six single digit boxes for an email verification code, in the glassy
 * OTP style: type to advance, backspace steps back, a pasted or
 * autocompleted code distributes across the boxes, and completing the
 * last digit submits through the parent form.
 */
export function CodeInput({
  id,
  value,
  onChange,
  onComplete,
  disabled = false,
  invalid = false,
  success = false,
  shakeKey = 0,
  groupLabel,
  describedBy,
  autoFocus = false,
}: CodeInputProps) {
  const boxes = useRef<Array<HTMLInputElement | null>>([]);
  const rowRef = useRef<HTMLDivElement>(null);
  const interacted = useRef(false);

  // A rejected code shakes the row once. Driven through the Web
  // Animations API from the shake counter, so no state mirrors it.
  useEffect(() => {
    if (!shakeKey) return;
    const row = rowRef.current;
    if (!row || typeof row.animate !== "function") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    row.animate(
      [
        { transform: "translateX(0)" },
        { transform: "translateX(-7px)", offset: 0.2 },
        { transform: "translateX(6px)", offset: 0.4 },
        { transform: "translateX(-4px)", offset: 0.6 },
        { transform: "translateX(3px)", offset: 0.8 },
        { transform: "translateX(0)" },
      ],
      { duration: 400, easing: "ease-in-out" },
    );
  }, [shakeKey]);

  useEffect(() => {
    // Focus once on mount only, and never steal focus back if the user
    // has already started typing (the effect can land after a fast
    // first keystroke under load).
    if (autoFocus && !interacted.current) boxes.current[Math.min(value.length, CODE_LENGTH - 1)]?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const digits = Array.from({ length: CODE_LENGTH }, (_, index) => value[index] ?? "");

  function focusBox(index: number) {
    const box = boxes.current[index];
    if (!box) return;
    box.focus();
    box.select();
  }

  function commit(next: string, focusIndex?: number) {
    interacted.current = true;
    onChange(next);
    if (focusIndex !== undefined && focusIndex < CODE_LENGTH) focusBox(focusIndex);
    if (next.length === CODE_LENGTH) onComplete?.(next);
  }

  /** Place pasted or autocompleted digits starting at a box. A box
   *  ahead of the digits entered so far starts at the first empty box,
   *  so a digit never lands in a later box than the one it appears in. */
  function distribute(index: number, raw: string) {
    const inserted = raw.replace(/\D/g, "");
    if (!inserted) return;
    const start = Math.min(index, value.length);
    const next = (value.slice(0, start) + inserted + value.slice(start + inserted.length)).slice(0, CODE_LENGTH);
    commit(next, Math.min(start + inserted.length, CODE_LENGTH - 1));
  }

  function handleChange(index: number, raw: string) {
    const cleaned = raw.replace(/\D/g, "");
    if (cleaned.length > 1) {
      distribute(index, cleaned);
      return;
    }
    if (cleaned.length === 1) {
      const start = Math.min(index, value.length);
      const next = (value.slice(0, start) + cleaned + value.slice(start + 1)).slice(0, CODE_LENGTH);
      commit(next, start + 1);
      return;
    }
    // The box was cleared (for example by the delete key): drop that
    // digit without shifting the ones after it into the wrong box.
    if (value[index]) commit(value.slice(0, index) + value.slice(index + 1));
  }

  function handleKeyDown(index: number, event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace") {
      event.preventDefault();
      if (digits[index]) {
        commit(value.slice(0, index) + value.slice(index + 1));
      } else if (index > 0) {
        commit(value.slice(0, index - 1) + value.slice(index));
        focusBox(index - 1);
      }
      return;
    }
    if (event.key === "Delete") {
      event.preventDefault();
      if (digits[index]) commit(value.slice(0, index) + value.slice(index + 1));
      return;
    }
    if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault();
      focusBox(index - 1);
      return;
    }
    if (event.key === "ArrowRight" && index < CODE_LENGTH - 1) {
      event.preventDefault();
      focusBox(index + 1);
    }
  }

  function handlePaste(index: number, event: React.ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData("text");
    if (!text) return;
    event.preventDefault();
    distribute(index, text);
  }

  return (
    <div
      ref={rowRef}
      role="group"
      aria-label={groupLabel}
      className={styles.row}
      data-invalid={invalid ? "true" : undefined}
      data-success={success ? "true" : undefined}
    >
      {digits.map((digit, index) => (
        <input
          key={index}
          ref={(node) => {
            boxes.current[index] = node;
          }}
          id={index === 0 ? id : undefined}
          className={styles.box}
          data-filled={digit ? "true" : undefined}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete={index === 0 ? "one-time-code" : "off"}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-label={index === 0 ? undefined : `Digit ${index + 1} of ${CODE_LENGTH}`}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          value={digit}
          disabled={disabled}
          onChange={(event) => handleChange(index, event.target.value)}
          onKeyDown={(event) => handleKeyDown(index, event)}
          onPaste={(event) => handlePaste(index, event)}
          onFocus={(event) => event.target.select()}
        />
      ))}
    </div>
  );
}
