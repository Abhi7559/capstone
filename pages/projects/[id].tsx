import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ErrorLayout } from "@/components/ErrorLayout";
import { MultiStepCreateTaskModal } from "@/components/MultiStepCreateTaskModal";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { Sidebar } from "@/components/Sidebar";
import { TaskDetailModal } from "@/components/TaskDetailModal";
import { TopBar } from "@/components/TopBar";
import { useMembers } from "@/hooks/useMembers";
import { useProjects, useUpdateProject } from "@/hooks/useProjects";
import {
  useDeleteTask,
  usePermanentDeleteTask,
  useProjectActivities,
  useRestoreTask,
  useTasks,
  useUpdateTask,
} from "@/hooks/useProjectTasks";
import { useAuthStore } from "@/store/useAuthStore";
import type { KanbanColumnDef, ProjectActivity } from "@/types/project";
import type { Task, TaskFilters, TaskPriority, TaskStatus } from "@/types/task";
import { isMemberActive } from "@/utils/memberUtils";
import { validateTaskStatusTransition } from "@/utils/taskUtils";

// ─── Local alias so the rest of the file stays unchanged ─────────────────────
interface KanbanColumn {
  id: string;
  label: string;
  status: string;
  color: string;
  isCustom?: boolean;
}

const STANDARD_COLUMN_STATUSES = new Set(["todo", "in_progress", "done"]);

const DEFAULT_COLUMNS: KanbanColumn[] = [
  {
    id: "col_todo",
    label: "TO DO",
    status: "todo",
    color: "bg-slate-100 border-slate-300 text-slate-700",
  },
  {
    id: "col_in_progress",
    label: "IN PROGRESS",
    status: "in_progress",
    color: "bg-blue-50 border-blue-200 text-blue-800",
  },
  {
    id: "col_done",
    label: "COMPLETED",
    status: "done",
    color: "bg-green-50 border-green-200 text-green-800",
  },
];

/** Convert frontend KanbanColumn → backend KanbanColumnDef shape */
function toColumnDef(col: KanbanColumn): KanbanColumnDef {
  return {
    id: col.id,
    label: col.label,
    status: col.status,
    color: col.color,
    isCustom: col.isCustom ?? false,
  };
}

/** Identify the terminal Completed column so it always remains at the end of the board */
function isCompletedColumn(
  col: Pick<KanbanColumn, "status" | "label">,
): boolean {
  const statusNorm = (col.status || "").trim().toLowerCase();
  const labelNorm = (col.label || "").trim().toLowerCase();
  return (
    statusNorm === "done" ||
    statusNorm === "completed" ||
    labelNorm === "completed"
  );
}

/** Keep COMPLETED fixed as the rightmost Kanban column across load, add, and reorder */
function ensureCompletedColumnLast(cols: KanbanColumn[]): KanbanColumn[] {
  const nonCompleted = cols.filter((c) => !isCompletedColumn(c));
  const completed = cols.filter((c) => isCompletedColumn(c));
  return [...nonCompleted, ...completed];
}

/** Convert backend KanbanColumnDef → local KanbanColumn shape */
function fromColumnDef(def: KanbanColumnDef): KanbanColumn {
  return {
    id: def.id,
    label: def.label,
    status: def.status,
    color: def.color,
    isCustom: def.isCustom,
  };
}

export default function ProjectTaskBoardPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { id } = router.query;
  const projectId = typeof id === "string" ? id : "";

  const currentUser = useAuthStore((state) => state.currentUser);
  const isAdmin = currentUser?.role === "admin";

  const { data: projects } = useProjects();
  const currentProject = projects?.find((p) => p.id === projectId);

  const { updateProject } = useUpdateProject();

  const { data: members } = useMembers();

  const { updateTask } = useUpdateTask();
  const { deleteTask, isLoading: isDeletingTask } = useDeleteTask();
  const { restoreTask, isLoading: isRestoringTask } = useRestoreTask();
  const { permanentDeleteTask, isLoading: isPermanentDeletingTask } =
    usePermanentDeleteTask();
  const { data: projectActivities, isLoading: isActivitiesLoading } =
    useProjectActivities(projectId);

  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [viewingTask, setViewingTask] = useState<Task | null>(null);
  const [deletingTask, setDeletingTask] = useState<Task | null>(null);
  const [restoringTask, setRestoringTask] = useState<Task | null>(null);
  const [permanentDeletingTaskId, setPermanentDeletingTaskId] = useState<
    string | null
  >(null);
  const [removingMember, setRemovingMember] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [isRemovingMember, setIsRemovingMember] = useState(false);
  const [deletingColumn, setDeletingColumn] = useState<KanbanColumn | null>(
    null,
  );
  const [isDeletingColumn, setIsDeletingColumn] = useState(false);
  const [selectedAddMemberId, setSelectedAddMemberId] = useState("");
  const [isAddingMember, setIsAddingMember] = useState(false);
  const [isArchivedTasksModalOpen, setIsArchivedTasksModalOpen] =
    useState(false);
  const [archivedSearchQuery, setArchivedSearchQuery] = useState("");
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // ─── Kanban Columns — loaded from project.kanbanColumns, fall back to defaults
  const [columns, setColumns] = useState<KanbanColumn[]>(DEFAULT_COLUMNS);
  const columnsInitialized = useRef(false);

  useEffect(() => {
    // Only initialise once from server data to avoid overwriting drag state
    if (!columnsInitialized.current && currentProject) {
      columnsInitialized.current = true;
      const saved = currentProject.kanbanColumns;
      if (saved && saved.length > 0) {
        setColumns(ensureCompletedColumnLast(saved.map(fromColumnDef)));
      } else {
        setColumns(DEFAULT_COLUMNS);
      }
    }
  }, [currentProject]);

  // ─── Persist columns to backend via existing PATCH /projects/:id ────────────
  const persistColumns = async (updated: KanbanColumn[]) => {
    if (!projectId || !isAdmin) return;
    try {
      await updateProject({
        id: projectId,
        input: { kanbanColumns: updated.map(toColumnDef) },
      });
    } catch {
      showToast("Column order saved locally but failed to sync to server.");
    }
  };

  // ─── Column drag-and-drop state ──────────────────────────────────────────────
  const [draggedColIdx, setDraggedColIdx] = useState<number | null>(null);
  const [dragOverColIdx, setDragOverColIdx] = useState<number | null>(null);

  const handleColumnDragStart = (e: React.DragEvent, index: number) => {
    if (!isAdmin) return;
    setDraggedColIdx(index);
    e.dataTransfer.setData("application/x-column-index", String(index));
    e.dataTransfer.effectAllowed = "move";
  };

  const handleColumnDragOver = (e: React.DragEvent, targetIndex: number) => {
    if (draggedColIdx !== null) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (dragOverColIdx !== targetIndex) {
        setDragOverColIdx(targetIndex);
      }
    } else {
      handleDragOver(e);
    }
  };

  const handleSectionDrop = async (
    e: React.DragEvent,
    targetIndex: number,
    targetStatus: TaskStatus,
  ) => {
    e.preventDefault();
    const colIndexStr = e.dataTransfer.getData("application/x-column-index");

    if (colIndexStr !== "" && draggedColIdx !== null) {
      const fromIdx = parseInt(colIndexStr, 10);
      setDraggedColIdx(null);
      setDragOverColIdx(null);

      if (fromIdx === targetIndex || Number.isNaN(fromIdx)) return;

      const updated = [...columns];
      const colToMove = columns[fromIdx];
      if (STANDARD_COLUMN_STATUSES.has(colToMove.status)) {
        showToast("Standard columns are fixed and cannot be moved.");
        return;
      }
      const targetCol = columns[targetIndex];
      const [movedCol] = updated.splice(fromIdx, 1);
      updated.splice(targetIndex, 0, movedCol);
      const normalized = ensureCompletedColumnLast(updated);

      const unchanged =
        normalized.map((c) => c.id).join("|") ===
        columns.map((c) => c.id).join("|");
      if (unchanged) {
        if (targetCol && isCompletedColumn(targetCol)) {
          showToast("Completed column must remain at the end.");
        }
        return;
      }

      setColumns(normalized);
      showToast("Column reordered!");
      await persistColumns(normalized);
    } else {
      setDraggedColIdx(null);
      setDragOverColIdx(null);
      handleDrop(e, targetStatus);
    }
  };

  const [isAddColumnModalOpen, setIsAddColumnModalOpen] = useState(false);
  const [isBacklogModalOpen, setIsBacklogModalOpen] = useState(false);
  const [newColumnName, setNewColumnName] = useState("");

  const [columnError, setColumnError] = useState<string | null>(null);

  const handleOpenAddColumnModal = () => {
    setNewColumnName("");

    setColumnError(null);
    setIsAddColumnModalOpen(true);
  };

  const handleAddColumn = async () => {
    const trimmedName = newColumnName.trim();
    if (!trimmedName) {
      setColumnError("Please enter a column name.");
      return;
    }

    if (columns.length >= 8) {
      setColumnError("A project can have at most 8 Kanban columns.");
      return;
    }

    const isDuplicate = columns.some(
      (col) =>
        col.label.toLowerCase() === trimmedName.toLowerCase() ||
        col.status.toLowerCase() ===
          trimmedName.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
    );

    if (isDuplicate) {
      setColumnError(
        "A column with this name already exists. Please choose a different name.",
      );
      return;
    }

    const colStatus = trimmedName.toLowerCase().replace(/[^a-z0-9]+/g, "_");
    const newCol: KanbanColumn = {
      id: `col_${Date.now()}`,
      label: trimmedName.toUpperCase(),
      status: colStatus,
      color: "bg-purple-50 border-purple-200 text-purple-800",
      isCustom: true,
    };

    let updated: KanbanColumn[];
    const doneIndex = columns.findIndex((c) => isCompletedColumn(c));
    if (doneIndex !== -1) {
      updated = [...columns];
      updated.splice(doneIndex, 0, newCol);
    } else {
      updated = [...columns, newCol];
    }
    updated = ensureCompletedColumnLast(updated);
    setColumns(updated);
    setNewColumnName("");
    setColumnError(null);
    setIsAddColumnModalOpen(false);
    showToast("Column added successfully!");

    // Persist to backend via PATCH /projects/:id
    await persistColumns(updated);
  };

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  };

  const handleConfirmDeleteTask = async () => {
    if (deletingTask) {
      try {
        await deleteTask(deletingTask.id);
        showToast("Task deleted successfully!");
        setDeletingTask(null);
      } catch (err: unknown) {
        const errorMsg =
          (err as Error)?.message || "Failed to delete task. Please try again.";
        showToast(errorMsg);
        // Do not delete or hide task on failure
        setDeletingTask(null);
      }
    }
  };

  const handleConfirmDeleteColumn = async () => {
    if (!deletingColumn) return;
    setIsDeletingColumn(true);
    try {
      const colToDelete = deletingColumn;
      // Move all tasks in the deleted column to backlog first
      const tasksInColumn = (tasks || []).filter(
        (t) => t.status === colToDelete.status,
      );
      for (const t of tasksInColumn) {
        try {
          await updateTask({
            taskId: t.id,
            input: { status: "backlog", projectId: t.projectId },
          });
        } catch {
          // Ignore individual task move failures silently
        }
      }

      const updated = columns.filter((c) => c.id !== colToDelete.id);
      setColumns(updated);

      const toastMsg =
        tasksInColumn.length > 0
          ? `Column ${colToDelete.label} deleted! ${tasksInColumn.length} task${tasksInColumn.length === 1 ? "" : "s"} moved to Backlog.`
          : `Column ${colToDelete.label} deleted!`;
      showToast(toastMsg);

      // Persist updated column list to backend
      await persistColumns(updated);
      setDeletingColumn(null);
    } catch (err: unknown) {
      showToast((err as Error)?.message || "Failed to delete column.");
    } finally {
      setIsDeletingColumn(false);
    }
  };

  const [searchQuery, setSearchQuery] = useState("");
  const [filters, setFilters] = useState<TaskFilters>({
    status: "all",
    priority: "all",
    assigneeId: "all",
    dueDate: "",
    tag: "all",
  });

  const handleClearFilters = () => {
    setFilters((prev) => ({
      status: "all",
      priority: "all",
      assigneeId: prev.assigneeId,
      dueDate: "",
      tag: "all",
    }));
    setSearchQuery("");
  };

  const {
    data: rawTasks,
    isLoading,
    isError,
    error,
  } = useTasks(projectId, filters);

  // Aggregate all unique tags from tasks across this project
  const availableTags = useMemo(() => {
    const tagSet = new Set<string>();
    (rawTasks || []).forEach((t) => {
      if (Array.isArray(t.tags)) {
        t.tags.forEach((tag) => {
          if (tag && typeof tag === "string" && tag.trim()) {
            tagSet.add(tag.trim().toLowerCase());
          }
        });
      }
    });
    return Array.from(tagSet).sort();
  }, [rawTasks]);

  const { data: archivedTasks = [] } = useTasks(projectId, {
    deletedOnly: true,
  });

  const handleRestoreTask = async (taskId: string) => {
    try {
      await restoreTask(taskId);
      showToast("Task restored to active board!");
      setRestoringTask(null);
    } catch (err: unknown) {
      showToast((err as Error)?.message || "Failed to restore task.");
    }
  };

  const handlePermanentDeleteTask = async (taskId: string) => {
    try {
      await permanentDeleteTask(taskId);
      showToast("Task permanently deleted.");
      setPermanentDeletingTaskId(null);
    } catch (err: unknown) {
      showToast(
        (err as Error)?.message || "Failed to permanently delete task.",
      );
    }
  };

  const handleConfirmRemoveMember = async () => {
    if (!currentProject || !removingMember) return;
    setIsRemovingMember(true);
    try {
      const updatedMemberIds = (currentProject.memberIds || []).filter(
        (id) => id !== removingMember.id,
      );
      await updateProject({
        id: currentProject.id,
        input: { memberIds: updatedMemberIds },
      });
      showToast(`${removingMember.name} removed from project.`);
      setRemovingMember(null);
    } catch (err: unknown) {
      showToast(
        (err as Error)?.message || "Failed to remove member from project.",
      );
    } finally {
      setIsRemovingMember(false);
    }
  };

  const tasks = (rawTasks || []).filter((t) => {
    // 1. Tag Filter
    if (filters.tag && filters.tag !== "all") {
      const match = t.tags?.some(
        (tag) => tag.toLowerCase() === filters.tag?.toLowerCase(),
      );
      if (!match) return false;
    }
    // 2. Text Search
    if (!searchQuery.trim()) return true;
    const query = searchQuery.toLowerCase();
    const titleMatch = t.title.toLowerCase().includes(query);
    const descMatch = t.description.toLowerCase().includes(query);
    const tagMatch = t.tags?.some((tag) => tag.toLowerCase().includes(query));
    return titleMatch || descMatch || tagMatch;
  });

  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);

  const getAssigneeName = (assigneeId?: string) => {
    if (!assigneeId) return "Unassigned";
    if (assigneeId === currentUser?.id) return `${currentUser.name} (You)`;
    const memberMatch = members?.find((m) => m.id === assigneeId);
    return memberMatch ? memberMatch.name : "Unassigned";
  };

  const handleDragStart = (e: React.DragEvent, task: Task) => {
    setDraggedTaskId(task.id);
    e.dataTransfer.setData("text/plain", task.id);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const [pendingBacklogMove, setPendingBacklogMove] = useState<{
    task: Task;
    targetStatus: TaskStatus;
  } | null>(null);

  const requestTaskStatusUpdate = async (
    task: Task,
    targetStatus: TaskStatus,
  ) => {
    if (currentProject?.status === "archived") {
      showToast("Cannot move tasks in archived projects.");
      return;
    }

    if (task.status === targetStatus) return;

    const currentNorm = (task.status || "").toLowerCase();
    const targetNorm = (targetStatus || "").toLowerCase();

    const transitionError = validateTaskStatusTransition(
      task.status,
      targetStatus,
      columns,
    );
    if (transitionError) {
      showToast(transitionError);
      return;
    }

    // Require confirmation when moving from Backlog to any active status
    if (currentNorm === "backlog" && targetNorm !== "backlog") {
      setPendingBacklogMove({ task, targetStatus });
      return;
    }

    await performTaskStatusUpdate(task, targetStatus);
  };

  const performTaskStatusUpdate = async (
    task: Task,
    targetStatus: TaskStatus,
  ) => {
    try {
      await updateTask({
        taskId: task.id,
        input: { status: targetStatus, projectId: task.projectId },
      });
      if (viewingTask?.id === task.id) {
        setViewingTask((prev) =>
          prev ? { ...prev, status: targetStatus } : null,
        );
      }
      const colLabel =
        columns.find((c) => c.status === targetStatus)?.label || targetStatus;
      showToast(`Task moved to ${colLabel}!`);
    } catch (err: unknown) {
      const message = (err as Error)?.message || "Failed to move task.";
      showToast(message);
    }
  };

  const handleConfirmBacklogMove = async () => {
    if (pendingBacklogMove) {
      const { task, targetStatus } = pendingBacklogMove;
      setPendingBacklogMove(null);
      await performTaskStatusUpdate(task, targetStatus);
    }
  };

  const handleDrop = async (e: React.DragEvent, targetStatus: TaskStatus) => {
    e.preventDefault();
    const taskId = draggedTaskId || e.dataTransfer.getData("text/plain");
    setDraggedTaskId(null);

    if (!taskId) return;

    const targetTask = tasks?.find((t) => t.id === taskId);
    if (targetTask) {
      await requestTaskStatusUpdate(targetTask, targetStatus);
    }
  };

  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isMobileTabMenuOpen, setIsMobileTabMenuOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<
    "overview" | "kanban" | "members" | "activity"
  >("overview");

  const handleTabChange = (
    tab: "overview" | "kanban" | "members" | "activity",
  ) => {
    setActiveTab(tab);
    if (router.isReady) {
      const query = { ...router.query, tab };
      router.push({ pathname: router.pathname, query }, undefined, {
        shallow: true,
      });
    }
  };

  useEffect(() => {
    if (activeTab === "activity" && projectId) {
      const cached = queryClient.getQueryData<ProjectActivity[]>([
        "projectActivities",
        projectId,
      ]);
      const hasPendingOptimistic = cached?.some((a) =>
        String(a.id).startsWith("optimistic-"),
      );
      if (!hasPendingOptimistic) {
        queryClient.invalidateQueries({
          queryKey: ["projectActivities", projectId],
        });
      }
    }
  }, [activeTab, projectId, queryClient]);

  useEffect(() => {
    if (!router.isReady) return;
    const tabParam = router.query.tab;
    if (
      tabParam === "kanban" ||
      tabParam === "members" ||
      tabParam === "activity" ||
      tabParam === "overview"
    ) {
      setActiveTab(tabParam);
    }
  }, [router.isReady, router.query.tab]);

  const projectTasks = tasks || [];

  if (projects && !currentProject) {
    return (
      <ProtectedRoute>
        <ErrorLayout
          code="404"
          title="Project Not Found"
          description={`The requested project ID "${projectId}" does not exist or may have been removed.`}
          icon="📁"
          iconBgColor="bg-red-50"
          iconTextColor="text-red-600"
        />
      </ProtectedRoute>
    );
  }

  return (
    <ProtectedRoute>
      <div className="flex min-h-screen bg-gray-100 font-sans">
        <Sidebar
          activeTab="projects"
          isOpen={isMobileSidebarOpen}
          onClose={() => setIsMobileSidebarOpen(false)}
        />

        {/* Main Content Pane */}
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <TopBar
            title={
              activeTab === "overview"
                ? "Project Details"
                : activeTab === "kanban"
                  ? "Kanban Board"
                  : activeTab === "members"
                    ? "Team Members"
                    : "Activity Log"
            }
            onMobileMenuToggle={() => setIsMobileSidebarOpen(true)}
          />

          <main className="flex-1 p-4 sm:p-6 md:p-8 overflow-y-auto overflow-x-hidden min-w-0">
            {/* Header */}
            <div className="mb-6">
              <button
                type="button"
                onClick={() => router.push("/projects")}
                className="text-xs font-semibold text-blue-600 hover:text-blue-800 mb-2 inline-flex items-center space-x-1"
              >
                <span>← Back to Projects</span>
              </button>
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <h1 className="text-xl sm:text-2xl font-bold text-gray-900 truncate">
                    {currentProject?.name || "Project Details"}
                  </h1>
                </div>

                <div className="flex flex-col md:flex-row items-stretch md:items-center gap-3 w-full md:w-auto">
                  {/* Mobile Collapsible Dropdown Sub-Navigation (< md viewports) */}
                  <div className="relative md:hidden w-full">
                    <button
                      type="button"
                      onClick={() =>
                        setIsMobileTabMenuOpen(!isMobileTabMenuOpen)
                      }
                      className="w-full flex items-center justify-between rounded-xl border border-gray-200 bg-white px-3.5 py-2.5 text-xs font-bold text-gray-800 shadow-sm transition hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <span className="flex items-center space-x-2">
                        <span className="text-gray-400 font-medium">Tab:</span>
                        <span className="text-blue-600 font-bold">
                          {activeTab === "overview" && "Overview"}
                          {activeTab === "kanban" && "Kanban Board"}
                          {activeTab === "members" && "Members"}
                          {activeTab === "activity" && "Activity"}
                        </span>
                      </span>
                      <svg
                        className={`w-4 h-4 text-gray-500 transition-transform duration-200 ${
                          isMobileTabMenuOpen ? "rotate-180" : ""
                        }`}
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                      >
                        <title>Toggle navigation menu</title>
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="2"
                          d="M19 9l-7 7-7-7"
                        />
                      </svg>
                    </button>

                    {isMobileTabMenuOpen && (
                      <div className="absolute left-0 right-0 mt-1.5 z-30 rounded-xl border border-gray-200 bg-white p-1.5 shadow-lg">
                        {(
                          [
                            { id: "overview", label: "Overview", icon: "📋" },
                            { id: "kanban", label: "Kanban Board", icon: "📊" },
                            { id: "members", label: "Members", icon: "👥" },
                            { id: "activity", label: "Activity", icon: "⚡" },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              setActiveTab(tab.id);
                              setIsMobileTabMenuOpen(false);
                            }}
                            className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-xs font-semibold transition ${
                              activeTab === tab.id
                                ? "bg-blue-50 text-blue-700"
                                : "text-gray-700 hover:bg-gray-50"
                            }`}
                          >
                            <span className="flex items-center space-x-2">
                              <span>{tab.icon}</span>
                              <span>{tab.label}</span>
                            </span>
                            {activeTab === tab.id && (
                              <span className="text-blue-600 font-bold text-xs">
                                ✓
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Desktop / Tablet Tab Switcher (>= md viewports) */}
                  <div className="hidden md:flex items-center rounded-lg border border-gray-200 bg-white p-1 shadow-sm overflow-x-auto max-w-full shrink-0">
                    <button
                      type="button"
                      onClick={() => handleTabChange("overview")}
                      className={`rounded-md px-3 py-1.5 text-xs font-semibold transition whitespace-nowrap ${
                        activeTab === "overview"
                          ? "bg-blue-600 text-white shadow-sm"
                          : "text-gray-600 hover:text-gray-900"
                      }`}
                    >
                      Overview
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTabChange("kanban")}
                      className={`rounded-md px-3 py-1.5 text-xs font-semibold transition whitespace-nowrap ${
                        activeTab === "kanban"
                          ? "bg-blue-600 text-white shadow-sm"
                          : "text-gray-600 hover:text-gray-900"
                      }`}
                    >
                      Kanban Board
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTabChange("members")}
                      className={`rounded-md px-3 py-1.5 text-xs font-semibold transition whitespace-nowrap ${
                        activeTab === "members"
                          ? "bg-blue-600 text-white shadow-sm"
                          : "text-gray-600 hover:text-gray-900"
                      }`}
                    >
                      Members
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTabChange("activity")}
                      className={`rounded-md px-3 py-1.5 text-xs font-semibold transition whitespace-nowrap ${
                        activeTab === "activity"
                          ? "bg-blue-600 text-white shadow-sm"
                          : "text-gray-600 hover:text-gray-900"
                      }`}
                    >
                      Activity
                    </button>
                  </div>

                  {activeTab === "kanban" && (
                    <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                      <button
                        type="button"
                        onClick={() => setIsBacklogModalOpen(true)}
                        className="rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-xs font-semibold text-gray-700 shadow-sm transition hover:bg-gray-50 focus:outline-none cursor-pointer flex items-center space-x-2"
                      >
                        <span className="text-sm">📦</span>
                        <span>Backlog</span>
                        <span className="rounded-full bg-amber-100 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                          {
                            (tasks || []).filter((t) => t.status === "backlog")
                              .length
                          }
                        </span>
                      </button>
                      {isAdmin && (
                        <>
                          <button
                            type="button"
                            onClick={() => setIsArchivedTasksModalOpen(true)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 px-3 py-2 text-xs font-semibold shadow-xs transition cursor-pointer"
                            title="View soft-deleted archived tasks"
                          >
                            <span>🗑️</span>
                            <span>Trash ({archivedTasks.length})</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleOpenAddColumnModal}
                            className="rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-xs font-semibold text-gray-700 shadow-sm transition hover:bg-gray-50 focus:outline-none cursor-pointer"
                          >
                            + Add Column
                          </button>
                          <button
                            type="button"
                            disabled={currentProject?.status === "archived"}
                            onClick={() => {
                              if (currentProject?.status === "archived") {
                                showToast(
                                  "Task creation is disabled for archived projects.",
                                );
                                return;
                              }
                              setIsTaskModalOpen(true);
                            }}
                            className={`rounded-lg px-4 py-2 text-xs font-semibold shadow-sm transition focus:outline-none ${
                              currentProject?.status === "archived"
                                ? "bg-gray-300 text-gray-500 cursor-not-allowed"
                                : "bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                            }`}
                            title={
                              currentProject?.status === "archived"
                                ? "Task creation is disabled for archived projects"
                                : "Create new task"
                            }
                          >
                            + Create Task
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Archived Project Alert Banner */}
            {currentProject?.status === "archived" && (
              <div className="mb-6 rounded-2xl bg-amber-500/10 border border-amber-500/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
                <div className="flex items-center gap-3">
                  <span className="text-2xl leading-none">📁</span>
                  <div>
                    <h4 className="text-xs font-bold text-amber-950 uppercase tracking-wider">
                      Archived Project Workspace
                    </h4>
                    <p className="text-xs text-amber-900 mt-0.5">
                      This project has been archived. All tasks and columns are
                      read-only. Click Restore to reactivate.
                    </p>
                  </div>
                </div>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await updateProject({
                          id: projectId,
                          input: { status: "active" },
                        });
                        showToast(
                          "Project successfully restored to active status!",
                        );
                      } catch {
                        showToast("Failed to restore project.");
                      }
                    }}
                    className="rounded-xl bg-amber-600 hover:bg-amber-700 text-white px-4 py-2 text-xs font-bold transition shadow-xs whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5 self-start sm:self-center"
                  >
                    <span>🔄</span> Restore Project
                  </button>
                )}
              </div>
            )}

            {activeTab === "overview" ? (
              /* PROJECT OVERVIEW INFORMATION VIEW */
              <div className="space-y-6 min-w-0">
                {/* Compact Project Information Header Card */}
                <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm space-y-3 min-w-0 overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center space-x-3">
                      <h2 className="text-lg font-bold text-gray-900">
                        Project Overview
                      </h2>
                      {currentProject?.category && (
                        <span className="inline-flex items-center rounded-md bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700 border border-slate-200">
                          📁 {currentProject.category}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center space-x-2">
                      <span
                        className={`inline-flex items-center rounded-full px-3 py-0.5 text-xs font-bold uppercase tracking-wider ${
                          currentProject?.priority === "high"
                            ? "bg-red-50 text-red-700 border border-red-200"
                            : currentProject?.priority === "medium"
                              ? "bg-amber-50 text-amber-700 border border-amber-200"
                              : "bg-blue-50 text-blue-700 border border-blue-200"
                        }`}
                      >
                        ⚡ {currentProject?.priority || "Medium"} Priority
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full px-3 py-0.5 text-xs font-bold uppercase tracking-wider ${
                          currentProject?.status === "active"
                            ? "bg-green-100 text-green-800 border border-green-200"
                            : currentProject?.status === "completed"
                              ? "bg-blue-100 text-blue-800 border border-blue-200"
                              : "bg-gray-100 text-gray-700 border border-gray-200"
                        }`}
                      >
                        {currentProject?.status || "Active"}
                      </span>
                    </div>
                  </div>

                  <div className="max-h-60 overflow-y-auto overflow-x-hidden pr-1 pt-1">
                    <p className="text-sm text-gray-600 leading-relaxed whitespace-pre-wrap break-all break-words">
                      {currentProject?.description ||
                        "No project description provided."}
                    </p>
                  </div>
                </div>

                <div className="grid gap-6 md:grid-cols-2">
                  {/* Key Details & Progress Metrics Card */}
                  <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm space-y-4">
                    <h3 className="text-xs font-bold text-gray-900 uppercase tracking-wider">
                      Key Metrics & Progress
                    </h3>

                    {/* Progress Bar */}
                    {(() => {
                      const total = projectTasks.length;
                      const completed = projectTasks.filter((t) => {
                        const s = (t.status || "").toLowerCase();
                        return s === "done" || s === "completed";
                      }).length;
                      const inProgress = projectTasks.filter(
                        (t) => (t.status || "").toLowerCase() === "in_progress",
                      ).length;
                      const pct =
                        total > 0 ? Math.round((completed / total) * 100) : 0;
                      const formattedCreatedDate = currentProject?.createdAt
                        ? new Date(currentProject.createdAt).toLocaleDateString(
                            "en-US",
                            { month: "short", day: "numeric", year: "numeric" },
                          )
                        : "N/A";

                      return (
                        <>
                          <div className="space-y-1.5">
                            <div className="flex justify-between text-xs font-semibold text-gray-700">
                              <span>Project Completion</span>
                              <span>{pct}%</span>
                            </div>
                            <div className="h-2.5 w-full rounded-full bg-gray-100 overflow-hidden">
                              <div
                                className="h-full rounded-full bg-blue-600 transition-all duration-500"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>

                          <div className="divide-y divide-gray-100 text-xs text-gray-600 pt-2">
                            {currentProject?.startDate && (
                              <div className="flex justify-between py-2">
                                <span className="font-medium text-gray-500">
                                  Start Date:
                                </span>
                                <span className="font-semibold text-gray-900">
                                  {new Date(
                                    currentProject.startDate,
                                  ).toLocaleDateString("en-US", {
                                    month: "short",
                                    day: "numeric",
                                    year: "numeric",
                                  })}
                                </span>
                              </div>
                            )}
                            {(currentProject?.dueDate ||
                              currentProject?.endDate) && (
                              <div className="flex justify-between py-2">
                                <span className="font-medium text-gray-500">
                                  Target Completion:
                                </span>
                                <span className="font-semibold text-gray-900">
                                  {new Date(
                                    currentProject.dueDate ||
                                      currentProject.endDate ||
                                      "",
                                  ).toLocaleDateString("en-US", {
                                    month: "short",
                                    day: "numeric",
                                    year: "numeric",
                                  })}
                                </span>
                              </div>
                            )}
                            <div className="flex justify-between py-2">
                              <span className="font-medium text-gray-500">
                                Created Date:
                              </span>
                              <span className="font-semibold text-gray-900">
                                {formattedCreatedDate}
                              </span>
                            </div>
                            <div className="flex justify-between py-2">
                              <span className="font-medium text-gray-500">
                                Total Tasks:
                              </span>
                              <span className="font-semibold text-gray-900">
                                {total} {total === 1 ? "task" : "tasks"}
                              </span>
                            </div>
                            <div className="flex justify-between py-2">
                              <span className="font-medium text-gray-500">
                                Completed Tasks:
                              </span>
                              <span className="font-semibold text-green-600">
                                {completed} {completed === 1 ? "task" : "tasks"}
                              </span>
                            </div>
                            <div className="flex justify-between py-2">
                              <span className="font-medium text-gray-500">
                                In Progress:
                              </span>
                              <span className="font-semibold text-blue-600">
                                {inProgress}{" "}
                                {inProgress === 1 ? "task" : "tasks"}
                              </span>
                            </div>
                          </div>
                        </>
                      );
                    })()}
                  </div>

                  {/* Assigned Team Members Card */}
                  <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm space-y-3">
                    <h3 className="text-xs font-bold text-gray-900 uppercase tracking-wider">
                      Assigned Team Members
                    </h3>
                    <div className="space-y-2">
                      {(() => {
                        const assigned = (members || []).filter((m) =>
                          currentProject?.memberIds &&
                          currentProject.memberIds.length > 0
                            ? currentProject.memberIds.includes(m.id)
                            : false,
                        );

                        if (assigned.length === 0) {
                          return (
                            <p className="text-xs text-gray-500 py-4 text-center">
                              No members assigned yet.
                            </p>
                          );
                        }

                        return assigned.map((member) => (
                          <div
                            key={member.id}
                            className="flex items-center justify-between rounded-lg bg-gray-50 p-2.5"
                          >
                            <div className="flex items-center space-x-2.5">
                              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-indigo-700 text-xs font-bold text-white uppercase shadow-sm">
                                {member.name.charAt(0)}
                              </div>
                              <div>
                                <p className="text-xs font-semibold text-gray-900">
                                  {member.name}
                                </p>
                                <p className="text-[10px] text-gray-500">
                                  {member.email}
                                </p>
                              </div>
                            </div>
                            <span
                              className={`rounded px-2 py-0.5 text-[10px] font-semibold capitalize ${
                                member.role === "admin"
                                  ? "bg-purple-100 text-purple-800 border border-purple-200"
                                  : "bg-blue-100 text-blue-800 border border-blue-200"
                              }`}
                            >
                              {member.role}
                            </span>
                          </div>
                        ));
                      })()}
                    </div>
                  </div>
                </div>
              </div>
            ) : activeTab === "members" ? (
              /* MEMBERS TAB VIEW */
              <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-gray-100 pb-4">
                  <div>
                    <h2 className="text-lg font-bold text-gray-900">
                      Project Team Members
                    </h2>
                    <p className="text-xs text-gray-500">
                      Manage team members assigned to collaborate on this
                      project.
                    </p>
                  </div>

                  {isAdmin && (
                    <div className="flex items-center space-x-2">
                      {(() => {
                        const currentMemberIds =
                          currentProject?.memberIds || [];
                        const unassignedMembers = (members || []).filter(
                          (m) => !currentMemberIds.includes(m.id),
                        );

                        const handleAddMemberToProject = async () => {
                          if (!selectedAddMemberId || !currentProject) return;
                          const targetMember = (members || []).find(
                            (m) => m.id === selectedAddMemberId,
                          );
                          if (targetMember && !isMemberActive(targetMember)) {
                            showToast(
                              `Cannot add inactive member '${targetMember.name}' until they set their password.`,
                            );
                            return;
                          }
                          setIsAddingMember(true);
                          try {
                            const updatedMemberIds = [
                              ...(currentProject.memberIds || []),
                              selectedAddMemberId,
                            ];
                            await updateProject({
                              id: currentProject.id,
                              input: { memberIds: updatedMemberIds },
                            });
                            showToast("Member added to project successfully!");
                            setSelectedAddMemberId("");
                          } catch (err: unknown) {
                            showToast(
                              (err as Error)?.message ||
                                "Failed to add member to project.",
                            );
                          } finally {
                            setIsAddingMember(false);
                          }
                        };

                        return (
                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              id="add-member-select"
                              className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 shadow-xs focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 min-w-[200px]"
                              value={selectedAddMemberId}
                              onChange={(e) =>
                                setSelectedAddMemberId(e.target.value)
                              }
                            >
                              <option value="">
                                -- Select Member to Add --
                              </option>
                              {unassignedMembers.length === 0 ? (
                                <option value="" disabled>
                                  All workspace members already assigned
                                </option>
                              ) : (
                                unassignedMembers.map((m) => {
                                  const active = isMemberActive(m);
                                  return (
                                    <option
                                      key={m.id}
                                      value={m.id}
                                      disabled={!active}
                                    >
                                      {m.name} ({m.email})
                                      {active
                                        ? ""
                                        : " — Inactive (Pending Activation)"}
                                    </option>
                                  );
                                })
                              )}
                            </select>

                            <button
                              type="button"
                              disabled={!selectedAddMemberId || isAddingMember}
                              onClick={handleAddMemberToProject}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-1.5 text-xs font-semibold shadow-xs transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                            >
                              <span>+</span>
                              {isAddingMember ? "Adding..." : "Add Member"}
                            </button>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>

                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                  {(() => {
                    const assignedMembers = (members || []).filter((m) =>
                      currentProject?.memberIds &&
                      currentProject.memberIds.length > 0
                        ? currentProject.memberIds.includes(m.id)
                        : false,
                    );
                    if (assignedMembers.length === 0) {
                      return (
                        <div className="col-span-full py-8 text-center text-xs text-gray-400">
                          No team members assigned to this project yet.
                        </div>
                      );
                    }
                    return assignedMembers.map((member) => (
                      <div
                        key={member.id}
                        className="group flex items-center justify-between rounded-xl border border-gray-200 p-4 bg-gray-50/50 hover:bg-white hover:border-gray-300 transition shadow-xs"
                      >
                        <div className="flex items-center space-x-3 min-w-0">
                          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-slate-900 font-bold text-white text-sm uppercase">
                            {member.name.charAt(0)}
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-gray-900 truncate">
                              {member.name}
                            </p>
                            <p className="text-xs text-gray-500 truncate">
                              {member.email}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1">
                              <span className="inline-block rounded bg-blue-100 px-2 py-0.5 text-[10px] font-semibold text-blue-800 capitalize">
                                {member.role}
                              </span>
                              {!isMemberActive(member) && (
                                <span className="inline-block rounded bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-semibold text-amber-700">
                                  Inactive
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {isAdmin && (
                          <button
                            type="button"
                            title="Remove member from project"
                            onClick={() => {
                              setRemovingMember({
                                id: member.id,
                                name: member.name,
                              });
                            }}
                            className="text-gray-400 hover:text-red-600 transition p-1.5 rounded-md hover:bg-red-50 flex-shrink-0 cursor-pointer"
                          >
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              className="h-4 w-4"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                              aria-hidden="true"
                            >
                              <title>Remove Member</title>
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                              />
                            </svg>
                          </button>
                        )}
                      </div>
                    ));
                  })()}
                </div>
              </div>
            ) : activeTab === "activity" ? (
              /* ACTIVITY TAB VIEW */
              <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-xs space-y-6">
                <div className="flex items-center justify-between border-b border-gray-100 pb-4">
                  <div>
                    <h2 className="text-lg font-bold text-gray-900 tracking-tight">
                      Activities
                    </h2>
                    <p className="text-xs text-gray-500 mt-0.5">
                      Audit trail of task transitions within this project
                      workspace.
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-bold text-blue-700 border border-blue-100">
                    ⚡ {projectActivities?.length || 0} Event
                    {projectActivities?.length === 1 ? "" : "s"}
                  </span>
                </div>

                {isActivitiesLoading ? (
                  <div className="py-12 text-center text-xs font-semibold text-gray-400">
                    Loading project activities...
                  </div>
                ) : !projectActivities || projectActivities.length === 0 ? (
                  <div className="py-12 text-center text-xs font-medium text-gray-500 space-y-1">
                    <p className="font-bold text-gray-700">
                      No activities yet.
                    </p>
                    <p className="text-[11px] text-gray-400">
                      Task status transitions will automatically generate audit
                      events here.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {projectActivities.map((act) => {
                      const formatStatus = (st: string) => {
                        const norm = (st || "").toLowerCase();
                        if (norm === "todo") return "Todo";
                        if (norm === "in_progress") return "In Progress";
                        if (norm === "done" || norm === "completed")
                          return "Completed";
                        if (norm === "backlog") return "Backlog";
                        return st.charAt(0).toUpperCase() + st.slice(1);
                      };

                      const formatDate = (dateStr: string) => {
                        try {
                          const d = new Date(dateStr);
                          if (Number.isNaN(d.getTime())) return dateStr;
                          return d.toLocaleString("en-GB", {
                            day: "2-digit",
                            month: "short",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                            hour12: true,
                          });
                        } catch {
                          return dateStr;
                        }
                      };

                      return (
                        <div
                          key={act.id}
                          className="flex items-start space-x-3 text-xs border-b border-gray-100 pb-3.5 last:border-0 last:pb-0"
                        >
                          <span className="text-blue-600 font-bold text-sm leading-none mt-0.5">
                            ●
                          </span>
                          <div className="space-y-0.5">
                            <p className="text-xs font-medium text-gray-800">
                              <strong className="text-gray-900 font-bold">
                                {act.userName}
                              </strong>{" "}
                              moved{" "}
                              <strong className="text-gray-900 font-bold">
                                "{act.taskTitle}"
                              </strong>{" "}
                              from{" "}
                              <span className="font-semibold text-gray-700">
                                {formatStatus(act.fromStatus)}
                              </span>{" "}
                              to{" "}
                              <span className="font-semibold text-emerald-700">
                                {formatStatus(act.toStatus)}
                              </span>
                            </p>
                            <p className="text-[11px] text-gray-400">
                              {formatDate(act.createdAt)}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              /* KANBAN BOARD VIEW */
              <>
                {/* Task Filter & Search Bar */}
                <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm mb-8 flex flex-wrap items-center justify-between gap-4 max-w-full overflow-hidden">
                  <div className="flex flex-wrap items-center gap-3 text-sm flex-1 min-w-0">
                    {/* Task Search Input */}
                    <div className="relative flex-1 min-w-[200px] max-w-xs">
                      <input
                        type="text"
                        placeholder="Search tasks..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 pl-8 text-xs outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                      />
                      <svg
                        className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-2.5"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                        xmlns="http://www.w3.org/2000/svg"
                        aria-hidden="true"
                      >
                        <title>Search Icon</title>
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="2"
                          d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                        />
                      </svg>
                    </div>

                    <span className="font-semibold text-gray-700 text-xs uppercase tracking-wider hidden sm:inline">
                      FILTER BY:
                    </span>

                    {/* Status Filter */}
                    <div className="min-w-0">
                      <select
                        value={filters.status || "all"}
                        onChange={(e) =>
                          setFilters((prev) => ({
                            ...prev,
                            status: e.target.value as TaskStatus | "all",
                          }))
                        }
                        className="max-w-[170px] truncate rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 outline-none focus:ring-2 focus:ring-blue-100 capitalize"
                      >
                        <option value="all">All Statuses</option>
                        {columns.map((col) => (
                          <option key={col.status} value={col.status}>
                            {col.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Priority Filter */}
                    <div className="min-w-0">
                      <select
                        value={filters.priority || "all"}
                        onChange={(e) =>
                          setFilters((prev) => ({
                            ...prev,
                            priority: e.target.value as TaskPriority | "all",
                          }))
                        }
                        className="max-w-[150px] truncate rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 outline-none focus:ring-2 focus:ring-blue-100"
                      >
                        <option value="all">All Priorities</option>
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                      </select>
                    </div>

                    {/* Tag Filter */}
                    <div className="min-w-0">
                      <select
                        value={filters.tag || "all"}
                        onChange={(e) =>
                          setFilters((prev) => ({
                            ...prev,
                            tag: e.target.value,
                          }))
                        }
                        className="max-w-[160px] truncate rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 outline-none focus:ring-2 focus:ring-blue-100 capitalize"
                        title="Filter tasks by tag"
                      >
                        <option value="all">🏷️ All Tags</option>
                        {availableTags.map((t) => (
                          <option key={t} value={t} title={`#${t}`}>
                            #{t.length > 18 ? `${t.slice(0, 15)}...` : t}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Only My Tasks Radio Button Toggle */}
                    <label
                      htmlFor="myTasksRadio"
                      className="inline-flex items-center space-x-2 cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 transition select-none"
                    >
                      <input
                        id="myTasksRadio"
                        type="radio"
                        checked={filters.assigneeId === currentUser?.id}
                        onClick={() => {
                          if (filters.assigneeId === currentUser?.id) {
                            setFilters((prev) => ({
                              ...prev,
                              assigneeId: "all",
                            }));
                          } else if (currentUser) {
                            setFilters((prev) => ({
                              ...prev,
                              assigneeId: currentUser.id,
                            }));
                          }
                        }}
                        onChange={() => {}}
                        className="h-4 w-4 border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                      />
                      <span>Only My Tasks</span>
                    </label>
                  </div>

                  {/* Clear Filters Button */}
                  {(searchQuery ||
                    filters.status !== "all" ||
                    filters.priority !== "all" ||
                    (filters.tag && filters.tag !== "all")) && (
                    <button
                      type="button"
                      onClick={handleClearFilters}
                      className="rounded-lg border border-gray-300 bg-gray-50 px-3 py-1.5 text-xs font-semibold text-gray-600 hover:bg-gray-100 hover:text-gray-900 transition"
                    >
                      Clear Filters ✕
                    </button>
                  )}
                </div>

                {/* Kanban Board Area */}
                {isLoading ? (
                  <div className="p-12 text-center text-gray-500 font-medium">
                    Loading project tasks...
                  </div>
                ) : isError ? (
                  <div className="rounded-xl bg-red-50 p-6 text-center border border-red-200 text-red-700 flex flex-col items-center justify-center space-y-3">
                    <p className="text-sm font-semibold">
                      {error
                        ? (error as Error).message
                        : "Unable to load project tasks at this time. Please try again."}
                    </p>
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                      className="rounded-lg bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700 transition cursor-pointer shadow-xs"
                    >
                      Retry Page
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap lg:flex-nowrap gap-6 overflow-x-auto pb-4">
                    {columns.map((col, index) => {
                      const columnTasks = (tasks || []).filter(
                        (t) => t.status === col.status,
                      );

                      return (
                        <section
                          key={col.status}
                          aria-label={`${col.label} column`}
                          onDragOver={(e) => handleColumnDragOver(e, index)}
                          onDrop={(e) =>
                            handleSectionDrop(e, index, col.status)
                          }
                          onDragLeave={() => {
                            if (dragOverColIdx === index)
                              setDragOverColIdx(null);
                          }}
                          className={`flex flex-col rounded-2xl border bg-gray-50/70 p-4 min-h-[520px] w-full min-w-[280px] lg:w-1/3 flex-1 transition-all ${
                            dragOverColIdx === index
                              ? "border-blue-500 ring-2 ring-blue-300 bg-blue-50/40 shadow-lg scale-[1.01]"
                              : draggedColIdx === index
                                ? "opacity-50 border-dashed border-gray-400"
                                : "border-gray-200 hover:border-gray-300"
                          }`}
                        >
                          {/* Column Header */}
                          <div className="flex justify-between items-center mb-4 px-1 pb-2 border-b border-gray-200/80">
                            <div className="flex items-center space-x-1.5">
                              {isAdmin &&
                                !STANDARD_COLUMN_STATUSES.has(col.status) && (
                                  <button
                                    type="button"
                                    draggable
                                    onDragStart={(e) =>
                                      handleColumnDragStart(e, index)
                                    }
                                    onDragEnd={() => {
                                      setDraggedColIdx(null);
                                      setDragOverColIdx(null);
                                    }}
                                    className="cursor-grab active:cursor-grabbing p-1 -ml-1 text-gray-400 hover:text-gray-700 hover:bg-gray-200/60 rounded transition flex items-center bg-transparent border-none"
                                    title="Drag to reorder column (Admin only)"
                                    aria-label="Drag to reorder column"
                                  >
                                    <svg
                                      className="w-3.5 h-3.5"
                                      viewBox="0 0 24 24"
                                      fill="currentColor"
                                      aria-hidden="true"
                                    >
                                      <circle cx="8" cy="6" r="1.5" />
                                      <circle cx="16" cy="6" r="1.5" />
                                      <circle cx="8" cy="12" r="1.5" />
                                      <circle cx="16" cy="12" r="1.5" />
                                      <circle cx="8" cy="18" r="1.5" />
                                      <circle cx="16" cy="18" r="1.5" />
                                    </svg>
                                  </button>
                                )}
                              <span
                                className={`px-2.5 py-1 rounded-md text-xs font-extrabold uppercase tracking-wider ${col.color}`}
                              >
                                {col.label}
                              </span>
                            </div>
                            <div className="flex items-center space-x-2">
                              <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-bold text-gray-600 shadow-sm border border-gray-200">
                                {columnTasks.length}
                              </span>
                              {isAdmin &&
                                col.isCustom &&
                                !STANDARD_COLUMN_STATUSES.has(col.status) && (
                                  <button
                                    type="button"
                                    onClick={() => setDeletingColumn(col)}
                                    title="Delete column (moves tasks back to BACKLOG)"
                                    className="rounded p-1 text-gray-400 hover:bg-red-50 hover:text-red-600 transition"
                                  >
                                    <svg
                                      className="w-3.5 h-3.5"
                                      fill="none"
                                      stroke="currentColor"
                                      viewBox="0 0 24 24"
                                      aria-hidden="true"
                                    >
                                      <title>Delete Column Icon</title>
                                      <path
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        strokeWidth="2"
                                        d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                                      />
                                    </svg>
                                  </button>
                                )}
                            </div>
                          </div>

                          {/* Column Task Cards Container */}
                          <div className="flex-1 space-y-3 flex flex-col">
                            {columnTasks.length === 0 ? (
                              <div className="flex-1 flex items-center justify-center rounded-xl border border-dashed border-gray-300 p-8 text-center text-xs text-gray-400 bg-white/50 min-h-[220px]">
                                No tasks in{" "}
                                {col.status === "in_progress"
                                  ? "progress"
                                  : col.label.toLowerCase()}
                              </div>
                            ) : (
                              columnTasks.map((task) => {
                                const canUserUpdateTaskStatus =
                                  isAdmin ||
                                  (Boolean(currentUser?.id) &&
                                    task.assigneeId === currentUser?.id);

                                return (
                                  <article
                                    key={task.id}
                                    draggable={canUserUpdateTaskStatus}
                                    onDragStart={(e) =>
                                      handleDragStart(e, task)
                                    }
                                    className={`group rounded-xl border border-gray-200 bg-white p-4 shadow-sm space-y-3 transition-all ${
                                      canUserUpdateTaskStatus
                                        ? "hover:shadow-md hover:border-blue-300 cursor-grab active:cursor-grabbing"
                                        : "cursor-default opacity-95"
                                    }`}
                                  >
                                    <div className="flex justify-between items-start gap-2 min-w-0">
                                      <button
                                        type="button"
                                        onClick={() => setViewingTask(task)}
                                        className="text-left text-sm font-bold text-gray-900 leading-snug hover:text-blue-600 transition flex-1 focus:outline-none break-all break-words min-w-0"
                                      >
                                        {task.title}
                                      </button>
                                      <span
                                        className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md shrink-0 ${
                                          task.priority === "high"
                                            ? "bg-red-100 text-red-700 border border-red-200"
                                            : task.priority === "medium"
                                              ? "bg-amber-100 text-amber-700 border border-amber-200"
                                              : "bg-gray-100 text-gray-600 border border-gray-200"
                                        }`}
                                      >
                                        {task.priority}
                                      </span>
                                    </div>

                                    <p className="text-xs text-gray-600 line-clamp-2 leading-relaxed break-all break-words">
                                      {task.description}
                                    </p>

                                    {/* Tags */}
                                    {task.tags && task.tags.length > 0 && (
                                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                                        {task.tags.map((tag) => {
                                          const isSelected =
                                            filters.tag?.toLowerCase() ===
                                            tag.toLowerCase();
                                          return (
                                            <button
                                              type="button"
                                              key={tag}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setFilters((prev) => ({
                                                  ...prev,
                                                  tag: isSelected
                                                    ? "all"
                                                    : tag.toLowerCase(),
                                                }));
                                              }}
                                              className={`px-2 py-0.5 rounded-md text-[10px] font-semibold break-all break-words cursor-pointer transition select-none ${
                                                isSelected
                                                  ? "bg-blue-600 text-white shadow-xs"
                                                  : "bg-blue-50 text-blue-700 border border-blue-100 hover:bg-blue-100"
                                              }`}
                                              title={
                                                isSelected
                                                  ? `Filtering by #${tag}. Click to clear`
                                                  : `Click to filter tasks by #${tag}`
                                              }
                                            >
                                              #{tag}
                                            </button>
                                          );
                                        })}
                                      </div>
                                    )}

                                    {/* Card Footer: Row 1 (Assignee & Date) + Row 2 (Status Dropdown, Edit, Delete) */}
                                    <div className="border-t border-gray-100 pt-2.5 mt-2 space-y-2 text-xs">
                                      {/* Line 1: Assignee with Avatar and Due Date */}
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center space-x-1.5 min-w-0 flex-1">
                                          {task.assigneeId ? (
                                            <div className="flex h-5 w-5 items-center justify-center rounded-full bg-blue-100 text-blue-700 text-[10px] font-bold shrink-0 uppercase border border-blue-200">
                                              {getAssigneeName(
                                                task.assigneeId,
                                              ).charAt(0)}
                                            </div>
                                          ) : (
                                            <div className="flex h-5 w-5 items-center justify-center rounded-full bg-gray-100 text-gray-400 text-[10px] shrink-0 border border-gray-200">
                                              <svg
                                                className="h-3 w-3 text-gray-400"
                                                fill="none"
                                                stroke="currentColor"
                                                viewBox="0 0 24 24"
                                                aria-hidden="true"
                                              >
                                                <path
                                                  strokeLinecap="round"
                                                  strokeLinejoin="round"
                                                  strokeWidth="2"
                                                  d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"
                                                />
                                              </svg>
                                            </div>
                                          )}
                                          <span
                                            className="truncate text-xs font-semibold text-gray-700"
                                            title={getAssigneeName(
                                              task.assigneeId,
                                            )}
                                          >
                                            {getAssigneeName(task.assigneeId)}
                                          </span>
                                        </div>

                                        {/* Due Date */}
                                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-500 whitespace-nowrap bg-gray-50 px-2 py-0.5 rounded-md border border-gray-200 shrink-0">
                                          📅{" "}
                                          {task.dueDate
                                            ? new Date(
                                                task.dueDate,
                                              ).toString() !== "Invalid Date"
                                              ? new Date(
                                                  task.dueDate,
                                                ).toLocaleDateString("en-US", {
                                                  month: "short",
                                                  day: "numeric",
                                                })
                                              : task.dueDate
                                            : "No date"}
                                        </span>
                                      </div>

                                      {/* Line 2: Status Dropdown, Edit, Delete (All strictly inside the box) */}
                                      <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-gray-100/70">
                                        <div className="flex-1 min-w-0">
                                          {canUserUpdateTaskStatus ? (
                                            <select
                                              value={task.status}
                                              onChange={async (e) => {
                                                const newStatus = e.target
                                                  .value as TaskStatus;
                                                await requestTaskStatusUpdate(
                                                  task,
                                                  newStatus,
                                                );
                                              }}
                                              className="w-full rounded-lg border border-gray-300 bg-white px-2 py-1 text-xs font-bold text-gray-700 focus:outline-none focus:ring-1 focus:ring-blue-500 capitalize cursor-pointer hover:border-blue-400 shadow-2xs truncate"
                                            >
                                              {columns.map((c) => (
                                                <option
                                                  key={c.status}
                                                  value={c.status}
                                                >
                                                  {c.label}
                                                </option>
                                              ))}
                                            </select>
                                          ) : (
                                            <span className="inline-block w-full text-center rounded-lg bg-gray-100 border border-gray-200 px-2 py-1 text-xs font-bold text-gray-600 uppercase tracking-wider truncate">
                                              {col.label}
                                            </span>
                                          )}
                                        </div>

                                        {/* Actions: Edit and Delete buttons */}
                                        {isAdmin && (
                                          <div className="flex items-center space-x-1 shrink-0">
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setEditingTask(task)
                                              }
                                              className="rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs font-semibold text-gray-700 hover:bg-blue-600 hover:text-white hover:border-blue-600 transition shadow-2xs"
                                            >
                                              Edit
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setDeletingTask(task)
                                              }
                                              title="Delete Task"
                                              className="rounded-lg border border-red-100 bg-red-50 p-1.5 text-red-600 hover:bg-red-600 hover:text-white hover:border-red-600 transition shadow-2xs flex items-center justify-center"
                                            >
                                              <svg
                                                className="w-3.5 h-3.5"
                                                fill="none"
                                                stroke="currentColor"
                                                viewBox="0 0 24 24"
                                                aria-hidden="true"
                                              >
                                                <title>Delete Task</title>
                                                <path
                                                  strokeLinecap="round"
                                                  strokeLinejoin="round"
                                                  strokeWidth="2"
                                                  d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                                                />
                                              </svg>
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  </article>
                                );
                              })
                            )}
                          </div>
                        </section>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </main>
        </div>

        {/* Unified Multi-Step Create / Edit Task Modal Component */}
        <MultiStepCreateTaskModal
          defaultProjectId={projectId}
          isOpen={isTaskModalOpen || Boolean(editingTask)}
          onClose={() => {
            setIsTaskModalOpen(false);
            setEditingTask(null);
          }}
          onSuccess={showToast}
          editingTask={editingTask}
          availableColumns={columns.map((c) => ({
            status: c.status,
            label: c.label,
          }))}
        />

        {/* Task Detail Information View Modal Component */}
        <TaskDetailModal
          task={viewingTask}
          isOpen={Boolean(viewingTask)}
          onClose={() => setViewingTask(null)}
          onEdit={(taskToEdit) => setEditingTask(taskToEdit)}
          onAttachmentChange={(updatedTask) => {
            setViewingTask(updatedTask);
            queryClient.invalidateQueries({ queryKey: ["projectTasks"] });
          }}
          onDelete={(taskToDelete) => setDeletingTask(taskToDelete)}
          onUpdateStatus={async (taskToUpdate, newStatus) => {
            await requestTaskStatusUpdate(taskToUpdate, newStatus);
          }}
          availableColumns={columns.map((c) => ({
            status: c.status,
            label: c.label,
          }))}
          members={members}
          projectName={currentProject?.name}
          currentUser={currentUser}
        />

        {/* Top-Center Floating Toast Notification */}
        {toastMessage && (
          <div className="fixed top-6 left-1/2 -translate-x-1/2 z-[100] flex items-center space-x-3 rounded-full bg-slate-900/90 backdrop-blur-md text-white px-5 py-2.5 text-xs font-semibold shadow-2xl border border-slate-700/50 animate-in fade-in slide-in-from-top-4 duration-200">
            <span className="flex h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
            <span>{toastMessage}</span>
            <button
              type="button"
              onClick={() => setToastMessage(null)}
              className="ml-2 text-slate-400 hover:text-white transition"
            >
              ✕
            </button>
          </div>
        )}

        {/* Task Delete Confirmation Modal */}
        {Boolean(deletingTask) && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
            <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl border border-gray-100 space-y-4">
              <h3 className="text-lg font-bold text-gray-900">Delete Task</h3>
              <p className="text-xs text-gray-600 leading-relaxed">
                Are you sure you want to delete task{" "}
                <strong className="text-gray-900">
                  "{deletingTask?.title}"
                </strong>
                ? This action will move the task to archives or delete it.
              </p>
              <div className="flex justify-end space-x-3 pt-2">
                <button
                  type="button"
                  onClick={() => setDeletingTask(null)}
                  className="rounded-xl border border-gray-300 px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteTask}
                  disabled={isDeletingTask}
                  className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition cursor-pointer"
                >
                  {isDeletingTask ? "Deleting..." : "Delete Task"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Permanent Delete Confirmation Modal - Stacked z-[75] */}
        {Boolean(permanentDeletingTaskId) && (
          <div className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm animate-in fade-in duration-150">
            <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-gray-100 space-y-4">
              <div className="flex items-center space-x-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-50 text-red-600 text-lg border border-red-200">
                  🗑️
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">
                    Delete Forever
                  </h3>
                  <p className="text-xs text-gray-500">
                    Irreversible task deletion
                  </p>
                </div>
              </div>
              <p className="text-xs text-gray-600 leading-relaxed">
                Are you sure you want to permanently delete this task? This
                action cannot be undone.
              </p>
              <div className="flex justify-end space-x-3 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  disabled={isPermanentDeletingTask}
                  onClick={() => setPermanentDeletingTaskId(null)}
                  className="rounded-xl border border-gray-300 px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 transition cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isPermanentDeletingTask}
                  onClick={() =>
                    permanentDeletingTaskId &&
                    handlePermanentDeleteTask(permanentDeletingTaskId)
                  }
                  className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition shadow-sm cursor-pointer"
                >
                  {isPermanentDeletingTask
                    ? "Deleting..."
                    : "Yes, Delete Forever"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Delete Kanban Column Confirmation Modal */}
        {Boolean(deletingColumn) && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in duration-150">
            <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-gray-100 space-y-4">
              <div className="flex items-center space-x-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amber-600 text-lg border border-amber-200">
                  ⚠️
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">
                    Delete Kanban Column
                  </h3>
                  <p className="text-xs text-gray-500">
                    Remove custom workflow stage
                  </p>
                </div>
              </div>
              <p className="text-xs text-gray-600 leading-relaxed">
                Are you sure you want to delete column{" "}
                <strong className="text-gray-900">
                  "{deletingColumn?.label}"
                </strong>
                ? Any tasks currently in this column will be automatically
                preserved and moved back to the <strong>Backlog</strong>.
              </p>
              <div className="flex justify-end space-x-3 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  disabled={isDeletingColumn}
                  onClick={() => setDeletingColumn(null)}
                  className="rounded-xl border border-gray-300 px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 transition cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeletingColumn}
                  onClick={handleConfirmDeleteColumn}
                  className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition shadow-sm cursor-pointer"
                >
                  {isDeletingColumn ? "Deleting..." : "Yes, Delete Column"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Remove Member from Project Confirmation Modal */}
        {Boolean(removingMember) && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in duration-150">
            <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-gray-100 space-y-4">
              <div className="flex items-center space-x-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-50 text-red-600 text-lg border border-red-200">
                  👤
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">
                    Remove Team Member
                  </h3>
                  <p className="text-xs text-gray-500">
                    Remove collaborator from project
                  </p>
                </div>
              </div>
              <p className="text-xs text-gray-600 leading-relaxed">
                Are you sure you want to remove{" "}
                <strong className="text-gray-900">
                  "{removingMember?.name}"
                </strong>{" "}
                from this project? They will no longer have access to this
                board.
              </p>
              <div className="flex justify-end space-x-3 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  disabled={isRemovingMember}
                  onClick={() => setRemovingMember(null)}
                  className="rounded-xl border border-gray-300 px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 transition cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isRemovingMember}
                  onClick={handleConfirmRemoveMember}
                  className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition shadow-sm cursor-pointer"
                >
                  {isRemovingMember ? "Removing..." : "Yes, Remove"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Task Restore Confirmation Modal - Stacked z-[70] Above All Dialogs */}
        {Boolean(restoringTask) && (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm animate-in fade-in duration-150">
            <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-gray-100 space-y-4">
              <div className="flex items-center space-x-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 text-lg border border-emerald-200">
                  🔄
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">
                    Restore Task
                  </h3>
                  <p className="text-xs text-gray-500">
                    Return task to active Kanban board
                  </p>
                </div>
              </div>
              <p className="text-xs text-gray-600 leading-relaxed">
                Are you sure you want to restore{" "}
                <strong className="text-gray-900">
                  "{restoringTask?.title}"
                </strong>{" "}
                back to the active task board?
              </p>
              <div className="flex justify-end space-x-3 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  disabled={isRestoringTask}
                  onClick={() => setRestoringTask(null)}
                  className="rounded-xl border border-gray-300 px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 transition cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() =>
                    restoringTask && handleRestoreTask(restoringTask.id)
                  }
                  disabled={isRestoringTask}
                  className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition shadow-sm cursor-pointer"
                >
                  {isRestoringTask ? "Restoring..." : "Confirm Restore"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Backlog Move Confirmation Modal */}
        {Boolean(pendingBacklogMove) && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
            <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl border border-gray-100 space-y-4">
              <h3 className="text-lg font-bold text-gray-900">
                Move Task from Backlog
              </h3>
              <p className="text-xs text-gray-600 leading-relaxed">
                Are you sure you want to move{" "}
                <strong>"{pendingBacklogMove?.task.title}"</strong> out of the
                Backlog to{" "}
                <strong>
                  {columns.find(
                    (c) => c.status === pendingBacklogMove?.targetStatus,
                  )?.label || pendingBacklogMove?.targetStatus}
                </strong>
                ?
              </p>
              <div className="flex justify-end space-x-3 pt-2">
                <button
                  type="button"
                  onClick={() => setPendingBacklogMove(null)}
                  className="rounded-xl border border-gray-300 px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmBacklogMove}
                  className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 transition"
                >
                  Confirm Move
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Add Column Modal Component */}
        {isAddColumnModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4">
            <div className="w-full max-w-md rounded-2xl border border-gray-100 bg-white p-6 shadow-2xl space-y-4">
              <div className="flex justify-between items-center">
                <h3 className="text-lg font-bold text-gray-900">
                  Add New Kanban Column
                </h3>
                <button
                  type="button"
                  onClick={() => setIsAddColumnModalOpen(false)}
                  className="text-gray-400 hover:text-gray-600 font-bold"
                >
                  ✕
                </button>
              </div>
              <p className="text-xs text-gray-500">
                Enter the name for your custom Kanban column (e.g. Testing, Code
                Review, In Review).
              </p>
              <div>
                <label
                  htmlFor="newColumnNameInput"
                  className="block text-xs font-bold text-gray-700 mb-1"
                >
                  Column Name
                </label>
                <input
                  id="newColumnNameInput"
                  type="text"
                  value={newColumnName}
                  onChange={(e) => {
                    setNewColumnName(e.target.value);
                    if (columnError) setColumnError(null);
                  }}
                  placeholder="e.g. Testing / QA"
                  className={`w-full rounded-lg border px-3.5 py-2 text-sm outline-none transition focus:ring-2 ${
                    columnError
                      ? "border-red-500 focus:ring-red-200"
                      : "border-gray-300 focus:border-blue-500 focus:ring-blue-100"
                  }`}
                />
                <div className="min-h-[18px] mt-1">
                  {columnError && (
                    <p className="text-xs text-red-600 font-medium">
                      {columnError}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex justify-end space-x-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsAddColumnModalOpen(false)}
                  className="rounded-lg border border-gray-300 px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleAddColumn}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-blue-700"
                >
                  Create Column
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Backlog Drawer / Modal Component */}
        {isBacklogModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
            <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl border border-gray-200 bg-white p-6 shadow-2xl">
              <div className="flex justify-between items-center pb-4 border-b border-gray-200 flex-shrink-0">
                <div>
                  <div className="flex items-center space-x-2">
                    <h3 className="text-lg font-bold text-gray-900">
                      Project Backlog
                    </h3>
                    <span className="rounded-full bg-amber-100 border border-amber-200 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                      {
                        (tasks || []).filter((t) => t.status === "backlog")
                          .length
                      }{" "}
                      tasks
                    </span>
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">
                    Tasks in backlog or moved from deleted columns.
                  </p>
                </div>
                <div className="flex items-center space-x-3">
                  <button
                    type="button"
                    onClick={() => setIsBacklogModalOpen(false)}
                    className="text-gray-400 hover:text-gray-600 font-bold p-1 text-base"
                  >
                    ✕
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto py-4 space-y-3">
                {(() => {
                  const backlogTasks = (tasks || []).filter(
                    (t) => t.status === "backlog",
                  );
                  if (backlogTasks.length === 0) {
                    return (
                      <div className="p-12 text-center text-xs text-gray-400 rounded-xl border border-dashed border-gray-200">
                        No tasks in backlog. All tasks are currently assigned to
                        active Kanban columns!
                      </div>
                    );
                  }

                  return backlogTasks.map((bTask) => (
                    <div
                      key={bTask.id}
                      className="rounded-xl border border-gray-200 bg-amber-50/40 p-4 space-y-2 hover:border-amber-300 transition"
                    >
                      <div className="flex justify-between items-start gap-2">
                        <h4 className="text-sm font-bold text-gray-900 break-all break-words min-w-0">
                          {bTask.title}
                        </h4>
                        <span
                          className={`shrink-0 text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md ${
                            bTask.priority === "high"
                              ? "bg-red-100 text-red-700"
                              : bTask.priority === "medium"
                                ? "bg-amber-100 text-amber-700"
                                : "bg-gray-100 text-gray-600"
                          }`}
                        >
                          {bTask.priority}
                        </span>
                      </div>
                      {bTask.description && (
                        <p className="text-xs text-gray-600 leading-relaxed line-clamp-3 break-all break-words whitespace-pre-wrap">
                          {bTask.description}
                        </p>
                      )}
                      <div className="flex items-center justify-between pt-2 border-t border-amber-100/80 text-xs">
                        <span className="text-[11px] text-gray-500">
                          Assignee:{" "}
                          <strong className="text-gray-800">
                            {getAssigneeName(bTask.assigneeId)}
                          </strong>
                        </span>
                        <div className="flex items-center space-x-2">
                          <label
                            htmlFor={`move-to-column-${bTask.id}`}
                            className="text-[11px] font-semibold text-gray-600"
                          >
                            Move to Column:
                          </label>
                          <select
                            id={`move-to-column-${bTask.id}`}
                            value={bTask.status}
                            onChange={async (e) => {
                              const newStatus = e.target.value as TaskStatus;
                              await requestTaskStatusUpdate(bTask, newStatus);
                            }}
                            className="rounded-lg border border-gray-300 bg-white px-2 py-1 text-xs font-bold text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-100 cursor-pointer"
                          >
                            <option value="backlog" disabled>
                              Select Column...
                            </option>
                            {columns.map((col) => (
                              <option key={col.status} value={col.status}>
                                {col.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  ));
                })()}
              </div>

              <div className="flex justify-end pt-3 border-t border-gray-200 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setIsBacklogModalOpen(false)}
                  className="rounded-lg bg-gray-900 px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-gray-800 transition"
                >
                  Close Backlog
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Archived / Soft-Deleted Tasks Modal Component */}
        {isArchivedTasksModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
            <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl border border-gray-200 bg-white p-6 shadow-2xl">
              <div className="flex justify-between items-center pb-4 border-b border-gray-200 flex-shrink-0">
                <div>
                  <div className="flex items-center space-x-2">
                    <span className="text-xl">📁</span>
                    <h3 className="text-lg font-bold text-gray-900">
                      Archived Tasks (Trash)
                    </h3>
                    <span className="rounded-full bg-amber-100 border border-amber-200 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                      {archivedTasks.length}{" "}
                      {archivedTasks.length === 1 ? "task" : "tasks"}
                    </span>
                  </div>
                  <p className="text-xs text-gray-500 mt-1">
                    Soft-deleted tasks are stored here safely. You can restore
                    them to active Kanban columns or permanently delete them.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsArchivedTasksModalOpen(false)}
                  className="text-gray-400 hover:text-gray-600 font-bold p-1 text-base cursor-pointer"
                  aria-label="Close archived tasks modal"
                >
                  ✕
                </button>
              </div>

              {/* Search Bar for Archived Tasks */}
              {archivedTasks.length > 0 && (
                <div className="pt-3 pb-1 flex-shrink-0">
                  <div className="relative">
                    <input
                      type="text"
                      placeholder="Search archived tasks by title, description..."
                      value={archivedSearchQuery}
                      onChange={(e) => setArchivedSearchQuery(e.target.value)}
                      className="w-full rounded-xl border border-gray-200 bg-gray-50/70 px-3.5 py-2 pl-9 text-xs text-gray-800 placeholder-gray-400 focus:bg-white focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 transition"
                    />
                    <svg
                      className="w-4 h-4 text-gray-400 absolute left-3 top-2.5"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                    >
                      <title>Search</title>
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="2"
                        d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                      />
                    </svg>
                  </div>
                </div>
              )}

              <div className="flex-1 overflow-y-auto py-4 space-y-3">
                {(() => {
                  const filteredArchived = archivedTasks.filter((t) => {
                    if (!archivedSearchQuery.trim()) return true;
                    const q = archivedSearchQuery.toLowerCase();
                    return (
                      t.title.toLowerCase().includes(q) ||
                      t.description.toLowerCase().includes(q)
                    );
                  });

                  if (filteredArchived.length === 0) {
                    return (
                      <div className="p-12 text-center text-xs text-gray-400 rounded-xl border border-dashed border-gray-200">
                        {archivedSearchQuery.trim()
                          ? "No archived tasks match your search filter."
                          : "No archived tasks in this project. Soft-deleted tasks will appear here."}
                      </div>
                    );
                  }

                  return filteredArchived.map((aTask) => (
                    <div
                      key={aTask.id}
                      className="rounded-xl border border-amber-200/80 bg-amber-50/30 p-4 space-y-2 hover:border-amber-300 transition"
                    >
                      <div className="flex justify-between items-start gap-3">
                        <div className="min-w-0 flex-1">
                          <h4 className="text-sm font-bold text-gray-900 truncate">
                            {aTask.title}
                          </h4>
                          {aTask.description && (
                            <p className="text-xs text-gray-600 line-clamp-2 mt-0.5 leading-relaxed break-all break-words">
                              {aTask.description}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 flex-shrink-0">
                          <span
                            className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md ${
                              aTask.priority === "high"
                                ? "bg-red-100 text-red-700"
                                : aTask.priority === "medium"
                                  ? "bg-amber-100 text-amber-700"
                                  : "bg-gray-100 text-gray-600"
                            }`}
                          >
                            {aTask.priority}
                          </span>
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-md bg-purple-100 text-purple-700">
                            {aTask.status.replace("_", " ")}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t border-amber-100 text-xs">
                        <span className="text-[11px] text-gray-500">
                          Assignee:{" "}
                          <strong className="text-gray-800">
                            {getAssigneeName(aTask.assigneeId)}
                          </strong>
                        </span>
                        <div className="flex items-center space-x-2">
                          <button
                            type="button"
                            disabled={isRestoringTask}
                            onClick={() => setRestoringTask(aTask)}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 text-xs font-bold transition shadow-2xs cursor-pointer disabled:opacity-50"
                          >
                            <span>🔄</span> Restore Task
                          </button>
                          {isAdmin && (
                            <button
                              type="button"
                              disabled={isPermanentDeletingTask}
                              onClick={() =>
                                setPermanentDeletingTaskId(aTask.id)
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                              title="Permanently remove from database"
                            >
                              <span>🗑️</span> Delete Forever
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ));
                })()}
              </div>

              <div className="flex justify-end pt-3 border-t border-gray-200 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setIsArchivedTasksModalOpen(false)}
                  className="rounded-lg bg-gray-900 px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-gray-800 transition cursor-pointer"
                >
                  Close Trash
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </ProtectedRoute>
  );
}
