import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { useMembers } from "@/hooks/useMembers";
import { useProjects } from "@/hooks/useProjects";
import { useCreateTask, useUpdateTask } from "@/hooks/useProjectTasks";
import {
  createTaskSchema,
  MAX_TAG_LENGTH,
  MAX_TAGS_PER_TASK,
  type MultiStepTaskFormValues,
  parseTaskTags,
} from "@/schemas/task.schema";
import type { Task, TaskPriority } from "@/types/task";
import { isMemberActive } from "@/utils/memberUtils";
import { validateTaskStatusTransition } from "@/utils/taskUtils";

interface MultiStepCreateTaskModalProps {
  defaultProjectId?: string;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (msg: string) => void;
  editingTask?: Task | null;
  availableColumns?: { status: string; label: string }[];
}

function getTodayLocalISO(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function MultiStepCreateTaskModal({
  defaultProjectId = "",
  isOpen,
  onClose,
  onSuccess,
  editingTask,
  availableColumns,
}: MultiStepCreateTaskModalProps) {
  const [currentStep, setCurrentStep] = useState<1 | 2 | 3 | 4>(1);
  const [tagDraft, setTagDraft] = useState("");

  const { data: projects } = useProjects();
  const { data: members } = useMembers();

  const {
    createTask,
    isLoading: isCreating,
    error: createError,
    reset: resetCreate,
  } = useCreateTask();

  const {
    updateTask,
    isLoading: isUpdating,
    error: updateError,
    reset: resetUpdate,
  } = useUpdateTask();

  const isLoading = isCreating || isUpdating;
  const error = createError || updateError;

  const todayStr = getTodayLocalISO();

  // Single React Hook Form instance across all steps (Pattern B)
  const {
    register,
    handleSubmit,
    trigger,
    watch,
    setValue,
    setError,
    clearErrors,
    reset: resetForm,
    formState: { errors },
  } = useForm<MultiStepTaskFormValues>({
    resolver: zodResolver(createTaskSchema),
    mode: "onTouched",
    defaultValues: {
      title: "",
      description: "",
      priority: "medium",
      projectId: defaultProjectId,
      assigneeId: "",
      startDate: todayStr,
      dueDate: "",
      tags: "",
      status: "todo",
    },
  });

  const formValues = watch();

  const targetProjectId = formValues.projectId || defaultProjectId;
  const selectedProject = projects?.find((p) => p.id === targetProjectId);
  const projectDueDate = selectedProject?.dueDate
    ? selectedProject.dueDate.split("T")[0]
    : undefined;
  const selectedAssignee = members?.find((m) => m.id === formValues.assigneeId);
  const projectMemberIds = selectedProject?.memberIds || [];
  const hasProjectMembers = projectMemberIds.length > 0;
  const isAssigneeInProject =
    !formValues.assigneeId ||
    (hasProjectMembers
      ? projectMemberIds.includes(formValues.assigneeId)
      : true);

  const projectMembers = (members || []).filter((m) =>
    projectMemberIds.includes(m.id),
  );
  const nonProjectMembers = (members || []).filter(
    (m) => !projectMemberIds.includes(m.id),
  );

  const activeProjects = (projects || []).filter(
    (p) => p.status !== "archived",
  );
  const hasActiveProjects = activeProjects.length > 0;
  const isTargetArchived = selectedProject?.status === "archived";
  const isTaskCreationBlocked =
    (!editingTask && !hasActiveProjects) || isTargetArchived;

  // Reset & Populate form when modal state or editingTarget changes
  useEffect(() => {
    if (isOpen) {
      const currentToday = getTodayLocalISO();
      if (editingTask) {
        const fallbackStart =
          editingTask.startDate ||
          (editingTask.dueDate && editingTask.dueDate < currentToday
            ? editingTask.dueDate
            : currentToday);
        resetForm({
          title: editingTask.title || "",
          description: editingTask.description || "",
          priority: editingTask.priority || "medium",
          projectId: editingTask.projectId || defaultProjectId,
          assigneeId: editingTask.assigneeId || "",
          startDate: fallbackStart,
          dueDate: editingTask.dueDate || "",
          tags: editingTask.tags ? editingTask.tags.join(", ") : "",
          status: editingTask.status || "todo",
        });
      } else {
        const defaultStatus =
          availableColumns && availableColumns.length > 0
            ? availableColumns.find((c) => c.status === "todo")?.status ||
              availableColumns[0].status
            : "todo";
        resetForm({
          title: "",
          description: "",
          priority: "medium",
          projectId: defaultProjectId,
          assigneeId: "",
          startDate: currentToday,
          dueDate: "",
          tags: "",
          status: defaultStatus,
        });
      }
      setCurrentStep(1);
      setTagDraft("");
      resetCreate();
      resetUpdate();
    }
  }, [
    isOpen,
    editingTask,
    defaultProjectId,
    availableColumns,
    resetForm,
    resetCreate,
    resetUpdate,
  ]);

  // Lock background body scroll when modal is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  const handleNextStep = async () => {
    let isValid = false;
    if (currentStep === 1) {
      isValid = await trigger(["title", "description", "priority"]);
      if (isValid && editingTask) {
        const transitionError = validateTaskStatusTransition(
          editingTask.status,
          formValues.status,
          availableColumns,
        );
        if (transitionError) {
          setError("status", {
            type: "manual",
            message: transitionError,
          });
          isValid = false;
        }
      }
    } else if (currentStep === 2) {
      isValid = await trigger(["projectId", "assigneeId"]);
      if (
        isValid &&
        formValues.assigneeId &&
        hasProjectMembers &&
        !projectMemberIds.includes(formValues.assigneeId)
      ) {
        setError("assigneeId", {
          type: "manual",
          message:
            "This member is not assigned to the selected project. Please select a valid project member or leave unassigned.",
        });
        isValid = false;
      }
    } else if (currentStep === 3) {
      isValid = await trigger(["startDate", "dueDate", "tags"]);
      const currentStart = formValues.startDate?.trim() || "";
      const currentDue = formValues.dueDate?.trim() || "";
      const initialStartDate = editingTask
        ? editingTask.startDate ||
          (editingTask.dueDate && editingTask.dueDate < todayStr
            ? editingTask.dueDate
            : todayStr)
        : "";
      const startDateModified =
        !editingTask || currentStart !== initialStartDate;
      const dueDateModified =
        !editingTask || currentDue !== (editingTask.dueDate || "");

      if (currentStart && startDateModified && currentStart < todayStr) {
        setError("startDate", {
          type: "manual",
          message: "Start date cannot be in the past",
        });
        isValid = false;
      }

      if (currentDue && dueDateModified && currentDue < todayStr) {
        setError("dueDate", {
          type: "manual",
          message: "Due date cannot be in the past",
        });
        isValid = false;
      }

      if (currentStart && currentDue && currentDue < currentStart) {
        setError("dueDate", {
          type: "manual",
          message: "Due date must be on or after the start date",
        });
        isValid = false;
      }

      if (projectDueDate) {
        if (
          currentStart &&
          startDateModified &&
          currentStart > projectDueDate
        ) {
          setError("startDate", {
            type: "manual",
            message: `Start date cannot exceed the project due date (${projectDueDate})`,
          });
          isValid = false;
        }
        if (currentDue && dueDateModified && currentDue > projectDueDate) {
          setError("dueDate", {
            type: "manual",
            message: `Due date cannot exceed the project due date (${projectDueDate})`,
          });
          isValid = false;
        }
      }
    }

    if (isValid) {
      setCurrentStep((prev) => (prev + 1) as 1 | 2 | 3 | 4);
    }
  };

  const handleBackStep = () => {
    setCurrentStep((prev) => (prev - 1) as 1 | 2 | 3 | 4);
  };

  const activeTags = parseTaskTags(formValues.tags);
  const isTagLimitReached = activeTags.length >= MAX_TAGS_PER_TASK;

  const addTag = (rawTag: string) => {
    const normalized = rawTag.trim().toLowerCase();
    if (!normalized) return;

    if (normalized.length > MAX_TAG_LENGTH) {
      setError("tags", {
        type: "manual",
        message: `Each tag must not exceed ${MAX_TAG_LENGTH} characters.`,
      });
      return;
    }

    if (activeTags.some((t) => t.toLowerCase() === normalized)) {
      setTagDraft("");
      clearErrors("tags");
      return;
    }

    if (activeTags.length >= MAX_TAGS_PER_TASK) {
      setError("tags", {
        type: "manual",
        message: `You can add at most ${MAX_TAGS_PER_TASK} tags per task.`,
      });
      return;
    }

    setValue("tags", [...activeTags, normalized].join(", "), {
      shouldValidate: true,
      shouldDirty: true,
    });
    clearErrors("tags");
    setTagDraft("");
  };

  const handleClose = () => {
    setCurrentStep(1);
    setTagDraft("");
    resetForm();
    resetCreate();
    resetUpdate();
    onClose();
  };

  // Submit complete payload only on final step
  const onSubmit = async (data: MultiStepTaskFormValues) => {
    if (currentStep < 4) return;
    try {
      const parsedTags = parseTaskTags(data.tags);

      if (editingTask) {
        const transitionError = validateTaskStatusTransition(
          editingTask.status,
          data.status,
          availableColumns,
        );
        if (transitionError) {
          setError("status", {
            type: "manual",
            message: transitionError,
          });
          setCurrentStep(1);
          return;
        }

        const resolvedStart = data.startDate?.trim();
        const shouldSendStart =
          resolvedStart &&
          (editingTask.startDate !== undefined ||
            resolvedStart >= todayStr ||
            resolvedStart !== editingTask.dueDate);

        await updateTask({
          taskId: editingTask.id,
          input: {
            title: data.title.trim(),
            description:
              data.description?.trim() || `${data.title} description`,
            priority: data.priority as TaskPriority,
            assigneeId:
              data.assigneeId && data.assigneeId.trim() !== ""
                ? data.assigneeId.trim()
                : undefined,
            startDate: shouldSendStart ? resolvedStart : undefined,
            dueDate:
              data.dueDate && data.dueDate.trim() !== ""
                ? data.dueDate.trim()
                : undefined,
            tags: parsedTags,
            status: data.status,
          },
        });
        onSuccess?.("Task updated successfully!");
      } else {
        await createTask({
          projectId: data.projectId,
          title: data.title.trim(),
          description: data.description?.trim() || `${data.title} description`,
          priority: data.priority as TaskPriority,
          status: data.status || "todo",
          assigneeId:
            data.assigneeId && data.assigneeId.trim() !== ""
              ? data.assigneeId.trim()
              : undefined,
          startDate: data.startDate?.trim() || todayStr,
          dueDate: data.dueDate?.trim() || data.startDate?.trim() || todayStr,
          tags: parsedTags,
        });
        onSuccess?.("Task created successfully!");
      }

      handleClose();
    } catch {
      // API failure preserves form data & renders error box
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-xl h-[580px] max-h-[90vh] flex flex-col rounded-2xl bg-white p-6 shadow-xl border border-gray-100 overflow-hidden">
        {/* Modal Header */}
        <div className="flex justify-between items-center mb-3">
          <div>
            <h2 className="text-xl font-bold text-gray-900">
              {editingTask ? "Edit Task" : "Create New Task"}
            </h2>
            <p className="text-xs text-gray-500">
              Step {currentStep} of 4 —{" "}
              {currentStep === 1
                ? "Task Details"
                : currentStep === 2
                  ? "Assignment"
                  : currentStep === 3
                    ? "Schedule"
                    : "Review & Submit"}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="text-gray-400 hover:text-gray-600 font-bold text-lg"
          >
            ✕
          </button>
        </div>

        {/* Step Progress Indicator Bar */}
        <div className="flex items-center space-x-2 mb-6">
          {[1, 2, 3, 4].map((stepNum) => {
            const isTaskTitleValid = Boolean(
              formValues.title && formValues.title.trim().length >= 3,
            );
            const isActive =
              stepNum < currentStep ||
              (stepNum === currentStep &&
                (currentStep > 1 || isTaskTitleValid));
            return (
              <div
                key={stepNum}
                className={`flex-1 h-2 rounded-full transition ${
                  isActive ? "bg-blue-600" : "bg-gray-200"
                }`}
              />
            );
          })}
        </div>

        {/* Warning/Error Banners */}
        {!editingTask && !hasActiveProjects && (
          <div className="mb-4 rounded-lg bg-amber-50 p-3 border border-amber-200 text-xs font-semibold text-amber-900 flex items-center gap-2">
            <span>⚠️</span>
            <span>
              Task creation is disabled because no active projects exist. Please
              create an active project first.
            </span>
          </div>
        )}

        {isTargetArchived && (
          <div className="mb-4 rounded-lg bg-red-50 p-3 border border-red-200 text-xs font-semibold text-red-800 flex items-center gap-2">
            <span>⛔</span>
            <span>
              Selected project &quot;{selectedProject?.name}&quot; is archived.
              Task creation is disabled for archived projects.
            </span>
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-xl bg-red-50 p-3.5 border border-red-200 flex items-start gap-2.5 shadow-sm">
            <svg
              className="w-4 h-4 text-red-600 mt-0.5 shrink-0"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              aria-hidden="true"
            >
              <title>Error</title>
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
            <div className="flex-1">
              <p className="text-xs font-semibold text-red-800 leading-relaxed">
                {error}
              </p>
            </div>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (currentStep === 4) {
              handleSubmit(onSubmit)(e);
            }
          }}
          noValidate
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (currentStep < 4) {
                handleNextStep();
              }
            }
          }}
          className="flex-1 flex flex-col justify-between min-h-0 overflow-hidden"
        >
          <div className="flex-1 overflow-y-auto overflow-x-hidden min-h-0 pr-1">
            {/* STEP 1: Task Details */}
            {currentStep === 1 && (
              <div className="space-y-4">
                <div>
                  <div className="flex justify-between items-center mb-1">
                    <label
                      htmlFor="taskTitle"
                      className="block text-sm font-medium text-gray-700"
                    >
                      Task Title *
                    </label>
                    <span
                      className={`text-xs font-semibold ${(formValues.title?.length || 0) >= 50 ? "text-red-600 font-bold" : "text-gray-400"}`}
                    >
                      {formValues.title?.length || 0}/50
                    </span>
                  </div>
                  <input
                    id="taskTitle"
                    type="text"
                    placeholder="e.g. Implement Multi-Step Form"
                    maxLength={50}
                    className={`w-full rounded-lg border px-3.5 py-2 text-sm outline-none transition focus:ring-2 ${
                      errors.title || (formValues.title?.length || 0) >= 50
                        ? "border-red-500 focus:ring-red-200"
                        : "border-gray-300 focus:border-gray-500 focus:ring-gray-100"
                    }`}
                    {...register("title")}
                  />
                  <div className="min-h-[18px] mt-1">
                    {errors.title ? (
                      <p className="text-xs text-red-600 font-medium">
                        {errors.title.message}
                      </p>
                    ) : (formValues.title?.length || 0) >= 50 ? (
                      <p className="text-xs text-red-600 font-medium flex items-center gap-1">
                        <span>⚠️</span> Maximum limit of 50 characters reached
                      </p>
                    ) : null}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="taskDescription"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    Description *
                  </label>
                  <textarea
                    id="taskDescription"
                    rows={3}
                    placeholder="Describe task scope and acceptance criteria..."
                    className={`w-full rounded-lg border px-3.5 py-2 text-sm outline-none transition focus:ring-2 ${
                      errors.description
                        ? "border-red-500 focus:ring-red-200"
                        : "border-gray-300 focus:border-gray-500 focus:ring-gray-100"
                    }`}
                    {...register("description")}
                  />
                  <div className="min-h-[18px] mt-1">
                    {errors.description && (
                      <p className="text-xs text-red-600 font-medium">
                        {errors.description.message}
                      </p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="taskPriority"
                      className="block text-sm font-medium text-gray-700 mb-1"
                    >
                      Priority *
                    </label>
                    <select
                      id="taskPriority"
                      className="w-full rounded-lg border border-gray-300 px-3.5 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-100"
                      {...register("priority")}
                    >
                      <option value="low">Low Priority</option>
                      <option value="medium">Medium Priority</option>
                      <option value="high">High Priority</option>
                    </select>
                    <div className="min-h-[18px] mt-1">
                      {errors.priority && (
                        <p className="text-xs text-red-600 font-medium">
                          {errors.priority.message}
                        </p>
                      )}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="taskStatus"
                      className="block text-sm font-medium text-gray-700 mb-1"
                    >
                      {editingTask
                        ? "Column / Status"
                        : "Initial Column / Status"}
                    </label>
                    <select
                      id="taskStatus"
                      className={`w-full rounded-lg border px-3.5 py-2 text-sm outline-none focus:ring-2 capitalize ${
                        errors.status
                          ? "border-red-500 focus:ring-red-200"
                          : "border-gray-300 focus:ring-gray-100"
                      }`}
                      {...register("status", {
                        onChange: () => clearErrors("status"),
                      })}
                    >
                      {(
                        availableColumns || [
                          { status: "todo", label: "TO DO" },
                          { status: "in_progress", label: "IN PROGRESS" },
                          { status: "done", label: "COMPLETED" },
                          { status: "backlog", label: "BACKLOG" },
                        ]
                      ).map((col) => (
                        <option key={col.status} value={col.status}>
                          {col.label}
                        </option>
                      ))}
                    </select>
                    <div className="min-h-[18px] mt-1">
                      {errors.status && (
                        <p className="text-xs text-red-600 font-medium">
                          {errors.status.message}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* STEP 2: Assignment */}
            {currentStep === 2 && (
              <div className="space-y-4">
                <div>
                  <label
                    htmlFor="taskProject"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    Target Project *
                  </label>

                  {defaultProjectId ? (
                    <div>
                      <div className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3.5 py-2.5 text-sm font-semibold text-gray-800 flex items-center justify-between shadow-xs">
                        <span className="flex items-center space-x-2">
                          <span>📁</span>
                          <span>
                            {selectedProject?.name || "Current Project"}
                          </span>
                        </span>
                        <span className="text-[10px] font-extrabold uppercase tracking-wider bg-blue-100 text-blue-700 px-2.5 py-0.5 rounded-full border border-blue-200">
                          Kanban Context
                        </span>
                      </div>
                      <p className="text-[11px] text-gray-500 mt-1">
                        Task is automatically associated with this board&apos;s
                        project.
                      </p>
                    </div>
                  ) : (
                    <div>
                      <select
                        id="taskProject"
                        className={`w-full rounded-lg border px-3.5 py-2 text-sm outline-none focus:ring-2 ${
                          errors.projectId
                            ? "border-red-500 focus:ring-red-200"
                            : "border-gray-300 focus:border-gray-500 focus:ring-gray-100"
                        }`}
                        {...register("projectId")}
                      >
                        <option value="">Select an active project...</option>
                        {activeProjects.map((proj) => (
                          <option key={proj.id} value={proj.id}>
                            {proj.name}
                          </option>
                        ))}
                      </select>
                      <div className="min-h-[18px] mt-1">
                        {errors.projectId && (
                          <p className="text-xs text-red-600 font-medium">
                            {errors.projectId.message}
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="taskAssignee"
                    className="block text-sm font-medium text-gray-700 mb-1"
                  >
                    Assignee{" "}
                    <span className="text-gray-400 font-normal">
                      (Optional)
                    </span>
                  </label>
                  <select
                    id="taskAssignee"
                    className={`w-full rounded-lg border px-3.5 py-2 text-sm outline-none focus:ring-2 ${
                      errors.assigneeId ||
                      (!isAssigneeInProject && formValues.assigneeId)
                        ? "border-red-500 focus:ring-red-200"
                        : "border-gray-300 focus:border-gray-500 focus:ring-gray-100"
                    }`}
                    {...register("assigneeId")}
                    onChange={(e) => {
                      register("assigneeId").onChange(e);
                      clearErrors("assigneeId");
                    }}
                  >
                    <option value="">Select an assignee (optional)...</option>
                    {projectMembers.length > 0 ? (
                      <>
                        <optgroup label="Project Members">
                          {projectMembers.map((mem) => {
                            const active = isMemberActive(mem);
                            return (
                              <option
                                key={mem.id}
                                value={mem.id}
                                disabled={!active}
                              >
                                {mem.name} ({mem.email})
                                {active
                                  ? ""
                                  : " — Inactive (Pending Activation)"}
                              </option>
                            );
                          })}
                        </optgroup>
                        {nonProjectMembers.length > 0 && (
                          <optgroup label="Other Members (Not assigned to this project)">
                            {nonProjectMembers.map((mem) => {
                              const active = isMemberActive(mem);
                              return (
                                <option
                                  key={mem.id}
                                  value={mem.id}
                                  disabled={!active}
                                >
                                  {mem.name} ({mem.email}) — Not in project
                                  {active ? "" : " (Inactive)"}
                                </option>
                              );
                            })}
                          </optgroup>
                        )}
                      </>
                    ) : (
                      members?.map((mem) => {
                        const active = isMemberActive(mem);
                        return (
                          <option
                            key={mem.id}
                            value={mem.id}
                            disabled={!active}
                          >
                            {mem.name} ({mem.email})
                            {active ? "" : " — Inactive (Pending Activation)"}
                          </option>
                        );
                      })
                    )}
                  </select>
                  <div className="min-h-[18px] mt-1">
                    {errors.assigneeId ? (
                      <p className="text-xs text-red-600 font-medium">
                        {errors.assigneeId.message}
                      </p>
                    ) : !isAssigneeInProject && formValues.assigneeId ? (
                      <p className="text-xs text-amber-600 font-medium">
                        ⚠️ Note: This member is not assigned to{" "}
                        {selectedProject?.name || "this project"}. Tasks can
                        only be assigned to project members.
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>
            )}

            {/* STEP 3: Schedule & Tags */}
            {currentStep === 3 && (
              <div className="space-y-4">
                {projectDueDate && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                      projectDueDate < todayStr && !editingTask
                        ? "border-red-200 bg-red-50 text-red-700"
                        : "border-blue-100 bg-blue-50 text-blue-800"
                    }`}
                  >
                    {projectDueDate < todayStr && !editingTask
                      ? `Project due date (${projectDueDate}) has already passed. Extend the project's due date before adding new tasks.`
                      : `Project Due Date: ${projectDueDate} — task dates cannot exceed this deadline.`}
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="taskStartDate"
                      className="block text-sm font-medium text-gray-700 mb-1"
                    >
                      Start Date *
                    </label>
                    <input
                      id="taskStartDate"
                      type="date"
                      min={!editingTask ? todayStr : undefined}
                      max={projectDueDate}
                      className={`w-full rounded-lg border px-3.5 py-2 text-sm outline-none focus:ring-2 ${
                        errors.startDate
                          ? "border-red-500 focus:ring-red-200"
                          : "border-gray-300 focus:border-gray-500 focus:ring-gray-100"
                      }`}
                      {...register("startDate", {
                        onChange: () => clearErrors(["startDate", "dueDate"]),
                      })}
                    />
                    <div className="min-h-[18px] mt-1">
                      {errors.startDate && (
                        <p className="text-xs text-red-600 font-medium">
                          {errors.startDate.message}
                        </p>
                      )}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="taskDueDate"
                      className="block text-sm font-medium text-gray-700 mb-1"
                    >
                      Due Date *
                    </label>
                    <input
                      id="taskDueDate"
                      type="date"
                      min={
                        formValues.startDate ||
                        (!editingTask ? todayStr : undefined)
                      }
                      max={projectDueDate}
                      className={`w-full rounded-lg border px-3.5 py-2 text-sm outline-none focus:ring-2 ${
                        errors.dueDate
                          ? "border-red-500 focus:ring-red-200"
                          : "border-gray-300 focus:border-gray-500 focus:ring-gray-100"
                      }`}
                      {...register("dueDate", {
                        onChange: () => clearErrors("dueDate"),
                      })}
                    />
                    <div className="min-h-[18px] mt-1">
                      {errors.dueDate && (
                        <p className="text-xs text-red-600 font-medium">
                          {errors.dueDate.message}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label
                      htmlFor="tagInput"
                      className="block text-sm font-semibold text-gray-800"
                    >
                      Categorization Tags
                    </label>
                    <div className="flex items-center gap-3 text-xs font-semibold">
                      <span
                        className={
                          tagDraft.length >= MAX_TAG_LENGTH
                            ? "text-amber-600"
                            : "text-gray-400"
                        }
                      >
                        {tagDraft.length}/{MAX_TAG_LENGTH} chars
                      </span>
                      <span
                        className={
                          isTagLimitReached ? "text-red-600" : "text-gray-500"
                        }
                      >
                        {activeTags.length}/{MAX_TAGS_PER_TASK} tags
                      </span>
                    </div>
                  </div>

                  {/* Input + Add Button */}
                  <div className="flex items-center gap-2 mb-2">
                    <input
                      id="tagInput"
                      type="text"
                      value={tagDraft}
                      maxLength={MAX_TAG_LENGTH}
                      disabled={isTagLimitReached}
                      onChange={(e) => {
                        setTagDraft(e.target.value.slice(0, MAX_TAG_LENGTH));
                        clearErrors("tags");
                      }}
                      placeholder={
                        isTagLimitReached
                          ? `Maximum ${MAX_TAGS_PER_TASK} tags reached`
                          : `Add tag (max ${MAX_TAG_LENGTH} chars)...`
                      }
                      className={`flex-1 rounded-xl border px-4 py-2.5 text-sm outline-none transition focus:ring-2 text-gray-700 disabled:bg-gray-100 disabled:cursor-not-allowed ${
                        errors.tags
                          ? "border-red-500 focus:ring-red-200"
                          : "border-gray-300 focus:border-purple-500 focus:ring-purple-100"
                      }`}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.stopPropagation();
                          addTag(tagDraft);
                        }
                      }}
                    />
                    <button
                      type="button"
                      disabled={isTagLimitReached || !tagDraft.trim()}
                      onClick={() => addTag(tagDraft)}
                      className="rounded-xl border border-gray-300 px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 hover:border-gray-400 transition disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Add
                    </button>
                  </div>

                  <div className="min-h-[18px] mb-2">
                    {errors.tags ? (
                      <p className="text-xs text-red-600 font-medium">
                        {errors.tags.message}
                      </p>
                    ) : isTagLimitReached ? (
                      <p className="text-xs text-amber-700 font-medium">
                        Maximum limit of {MAX_TAGS_PER_TASK} tags per task
                        reached.
                      </p>
                    ) : null}
                  </div>

                  {/* Quick Add Pills */}
                  <div className="flex items-center gap-2 mb-3">
                    <span className="text-xs font-semibold text-gray-500">
                      Quick Add:
                    </span>
                    {["ui", "backend", "docs"].map((quickTag) => {
                      const isAdded = activeTags.some(
                        (t) => t.toLowerCase() === quickTag,
                      );
                      return (
                        <button
                          key={quickTag}
                          type="button"
                          disabled={isAdded || isTagLimitReached}
                          onClick={() => addTag(quickTag)}
                          className={`rounded-lg border border-dashed px-2.5 py-1 text-xs font-medium transition ${
                            isAdded || isTagLimitReached
                              ? "border-purple-300 bg-purple-50 text-purple-600 opacity-60 cursor-default"
                              : "border-slate-300 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:border-slate-400"
                          }`}
                        >
                          + {quickTag}
                        </button>
                      );
                    })}
                  </div>

                  {/* Active Tag Badges */}
                  <div className="flex flex-wrap gap-2 pt-1">
                    {activeTags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-xl border border-purple-200 bg-purple-50/80 px-3 py-1 text-xs font-semibold text-purple-700"
                      >
                        <svg
                          className="w-3.5 h-3.5 text-purple-600 shrink-0"
                          fill="currentColor"
                          viewBox="0 0 20 20"
                          aria-hidden="true"
                        >
                          <path
                            fillRule="evenodd"
                            d="M17.707 9.293a1 1 0 000-1.414l-7-7A1 1 0 0010 1H4a3 3 0 00-3 3v6a1 1 0 00.293.707l7 7a1 1 0 001.414 0l6-6zM5 5a1 1 0 100-2 1 1 0 000 2z"
                            clipRule="evenodd"
                          />
                        </svg>
                        <span className="break-all break-words">{tag}</span>
                        <button
                          type="button"
                          onClick={() => {
                            const filtered = activeTags
                              .filter((t) => t !== tag)
                              .join(", ");
                            setValue("tags", filtered, {
                              shouldValidate: true,
                              shouldDirty: true,
                            });
                            clearErrors("tags");
                          }}
                          className="text-purple-400 hover:text-purple-700 text-sm font-bold leading-none ml-0.5"
                          aria-label={`Remove tag ${tag}`}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* STEP 4: Review & Final Submit */}
            {currentStep === 4 && (
              <div className="space-y-3 bg-gray-50 p-4 rounded-xl border border-gray-200 min-w-0 overflow-hidden">
                <h3 className="text-sm font-bold text-gray-800 border-b pb-2">
                  Review Task Details
                </h3>
                <div className="grid grid-cols-2 gap-3 text-xs min-w-0">
                  <div className="min-w-0">
                    <span className="text-gray-500">Title:</span>
                    <p className="font-semibold text-gray-900 break-all break-words">
                      {formValues.title}
                    </p>
                  </div>
                  <div className="min-w-0">
                    <span className="text-gray-500">Priority:</span>
                    <p className="font-semibold text-gray-900 uppercase">
                      {formValues.priority}
                    </p>
                  </div>
                  <div className="col-span-2 min-w-0">
                    <span className="text-gray-500">Description:</span>
                    <div className="mt-0.5 max-h-36 overflow-y-auto overflow-x-hidden rounded-lg bg-white/70 p-2 border border-gray-200/70">
                      <p className="font-medium text-gray-800 break-all break-words whitespace-pre-wrap">
                        {formValues.description}
                      </p>
                    </div>
                  </div>
                  <div className="min-w-0">
                    <span className="text-gray-500">Project:</span>
                    <p className="font-semibold text-gray-900 break-all break-words">
                      {selectedProject?.name || formValues.projectId}
                    </p>
                  </div>
                  <div className="min-w-0">
                    <span className="text-gray-500">Assignee:</span>
                    <p className="font-semibold text-gray-900 flex items-center gap-1.5 flex-wrap break-all break-words">
                      <span>
                        {selectedAssignee?.name ||
                          formValues.assigneeId ||
                          "Unassigned"}
                      </span>
                      {selectedAssignee &&
                        hasProjectMembers &&
                        !projectMemberIds.includes(selectedAssignee.id) && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                            Not in project
                          </span>
                        )}
                    </p>
                  </div>
                  <div className="min-w-0">
                    <span className="text-gray-500">Start Date:</span>
                    <p className="font-semibold text-gray-900">
                      {formValues.startDate || "Not set"}
                    </p>
                  </div>
                  <div className="min-w-0">
                    <span className="text-gray-500">Due Date:</span>
                    <p className="font-semibold text-gray-900">
                      {formValues.dueDate}
                    </p>
                  </div>
                  <div className="col-span-2 min-w-0">
                    <span className="text-gray-500">Tags:</span>
                    <p className="font-semibold text-gray-900 break-all break-words whitespace-pre-wrap">
                      {formValues.tags || "None"}
                    </p>
                  </div>
                  <div className="min-w-0">
                    <span className="text-gray-500">Column / Status:</span>
                    <p className="font-semibold text-gray-900 uppercase break-all break-words">
                      {availableColumns?.find(
                        (c) => c.status === formValues.status,
                      )?.label ||
                        (formValues.status
                          ? formValues.status.replace("_", " ")
                          : "TO DO")}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Footer Controls */}
          <div className="shrink-0 flex justify-between items-center pt-4 mt-2 border-t border-gray-100 bg-white">
            {currentStep > 1 ? (
              <button
                type="button"
                onClick={handleBackStep}
                className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
              >
                ← Back
              </button>
            ) : (
              <div />
            )}

            {currentStep < 4 ? (
              <button
                type="button"
                onClick={handleNextStep}
                disabled={isTaskCreationBlocked}
                className="rounded-lg bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Next →
              </button>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  if (currentStep === 4) {
                    handleSubmit(onSubmit)();
                  }
                }}
                disabled={isLoading || isTaskCreationBlocked}
                className="rounded-lg bg-green-600 px-6 py-2 text-sm font-semibold text-white hover:bg-green-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isLoading
                  ? editingTask
                    ? "Saving Task..."
                    : "Creating Task..."
                  : editingTask
                    ? "Update Task"
                    : "Create Task"}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
