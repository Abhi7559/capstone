export interface WorkflowColumn {
  status: string;
  label: string;
}

/**
 * Validates Kanban workflow transitions consistently across board moves and task editing.
 * Prevents skipping "In Progress" directly from "To Do" into downstream stages
 * (including post-progress custom columns such as QA/Testing or Completed).
 */
export function validateTaskStatusTransition(
  fromStatus: string | undefined,
  toStatus: string | undefined,
  columns?: WorkflowColumn[],
): string | null {
  const currentNorm = (fromStatus || "").trim().toLowerCase();
  const targetNorm = (toStatus || "").trim().toLowerCase();

  if (!targetNorm || currentNorm === targetNorm) {
    return null;
  }

  if (
    currentNorm === "todo" &&
    targetNorm !== "backlog" &&
    targetNorm !== "in_progress"
  ) {
    if (targetNorm === "done" || targetNorm === "completed") {
      return "Task must be moved to In Progress before it can be completed.";
    }

    const inProgressIdx = (columns || []).findIndex(
      (c) => (c.status || "").trim().toLowerCase() === "in_progress",
    );
    const targetIdx = (columns || []).findIndex(
      (c) => (c.status || "").trim().toLowerCase() === targetNorm,
    );
    const targetCol = (columns || []).find(
      (c) => (c.status || "").trim().toLowerCase() === targetNorm,
    );

    if (inProgressIdx === -1 || targetIdx === -1 || targetIdx > inProgressIdx) {
      return `Task must be moved to In Progress before moving to ${
        targetCol?.label || toStatus
      }.`;
    }
  }

  return null;
}
