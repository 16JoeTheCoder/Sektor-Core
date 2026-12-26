import type { AgentFocusTarget, OperatorLaunchContext } from "@sektor/core";
import { useAdmin } from "../lib/context";
import { cx } from "./kit";

/** "✦ Edit with Agent": opens the Operator already aimed at this exact thing. */
export function AgentButton({ source, label, targetRef, focus, prompt, children = "Edit with Agent", size = "sm", className, testId }: {
  source: OperatorLaunchContext["source"];
  label: string;
  targetRef: string;
  focus: Omit<AgentFocusTarget, "status" | "label"> & { label?: string };
  prompt?: string;
  children?: string;
  size?: "sm" | "md";
  className?: string;
  testId?: string;
}) {
  const { openOperator, canEdit } = useAdmin();
  if (!canEdit) return null;
  return (
    <button
      type="button"
      data-testid={testId ?? "edit-with-agent"}
      onClick={() => openOperator({ source, label, targetRef, focusTarget: { ...focus, label: focus.label ?? label, status: "reading" }, ...(prompt ? { suggestedPrompt: prompt } : {}) })}
      className={cx("btn btn-plain gap-1.5 border-accent/40 text-ink hover:border-accent", size === "sm" && "btn-sm", className)}
    >
      <span aria-hidden className="text-accent">✦</span>
      {children}
    </button>
  );
}
