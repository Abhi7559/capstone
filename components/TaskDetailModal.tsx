import { useEffect, useState } from "react";
import type { User } from "@/types/auth";
import type { Task } from "@/types/task";

interface TaskDetailModalProps {
  task: Task | null;
  isOpen: boolean;
  onClose: () => void;
  onEdit?: (task: Task) => void;
  onDelete?: (task: Task) => void;
  onAttachmentChange?: (updatedTask: Task) => void;
  onUpdateStatus?: (task: Task, newStatus: string) => Promise<void>;
  availableColumns?: { status: string; label: string }[];
  members?: User[];
  projectName?: string;
  currentUser?: User | null;
}

export function TaskDetailModal({
  task,
  isOpen,
  onClose,
  onEdit,
  onDelete,
  onAttachmentChange,
  onUpdateStatus,
  availableColumns,
  members,
  projectName: _projectName,
  currentUser,
}: TaskDetailModalProps) {
  const [currentAttachment, setCurrentAttachment] = useState<string | null>(
    task?.attachmentName || null,
  );
  const [isUploading, setIsUploading] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showConfirmDelete, setShowConfirmDelete] = useState(false);
  const [attachmentMessage, setAttachmentMessage] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // RBAC: Only Admin or the task's assigned member can upload or delete attachments
  const isUserAdmin = (currentUser?.role || "").toLowerCase() === "admin";
  const isAssignee = Boolean(
    currentUser?.id && task?.assigneeId && currentUser.id === task.assigneeId,
  );
  const canManageAttachment = isUserAdmin || isAssignee;

  useEffect(() => {
    setCurrentAttachment(task?.attachmentName || null);
    setShowConfirmDelete(false);
    setAttachmentMessage(null);
    setUploadError(null);
  }, [task]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation();
    const file = e.target.files?.[0];
    if (!file || !task || isUploading) return;

    setIsUploading(true);
    setUploadError(null);
    setAttachmentMessage(null);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch(`/api/tasks/${task.id}/attachment`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${localStorage.getItem("token") || ""}`,
        },
        body: formData,
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(
          errData.detail || errData.message || "Failed to upload file to S3",
        );
      }

      const resData = await res.json();
      const updatedTask: Task = {
        ...task,
        attachmentName:
          resData.attachment?.filename || resData.attachment_name || file.name,
        attachmentKey: resData.attachment?.key || resData.attachment_key,
        ...(resData.task || resData),
      };

      // Set attachment in modal immediately
      setCurrentAttachment(updatedTask.attachmentName || file.name);
      setAttachmentMessage({
        text: "Attachment uploaded successfully.",
        isError: false,
      });

      // Update task object reference so details view stays in sync
      if (task) {
        task.attachmentName = updatedTask.attachmentName;
        task.attachmentKey = updatedTask.attachmentKey;
      }

      // Notify parent to update task list WITHOUT triggering Edit Task modal
      if (onAttachmentChange) {
        onAttachmentChange(updatedTask);
      }
    } catch (err: unknown) {
      setUploadError(
        err instanceof Error
          ? err.message
          : "Failed to upload file to S3. Please retry.",
      );
    } finally {
      setIsUploading(false);
      // Reset input value so re-uploading the same file works
      e.target.value = "";
    }
  };

  const handleDownload = async () => {
    if (!task) return;
    setIsDownloading(true);
    try {
      const res = await fetch(`/api/tasks/${task.id}/attachment/download`, {
        headers: {
          Authorization: `Bearer ${localStorage.getItem("token") || ""}`,
        },
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || "Failed to download task attachment");
      }

      // Check if response is JSON (presigned URL) or direct file blob
      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const data = await res.json();
        let downloadUrl = data.download_url;
        if (downloadUrl) {
          // If URL points to internal Docker host floci:4566, remap to localhost:4566 for browser
          if (downloadUrl.includes("floci:4566")) {
            downloadUrl = downloadUrl.replace("floci:4566", "localhost:4566");
          }
          const a = document.createElement("a");
          a.href = downloadUrl;
          a.download = data.filename || task.attachmentName || "attachment";
          document.body.appendChild(a);
          a.click();
          a.remove();
          return;
        }
      }

      // If binary or direct stream, download via Blob
      const blob = await res.blob();
      const objectUrl = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = task.attachmentName || "attachment";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(objectUrl);
    } catch (err: unknown) {
      alert(
        err instanceof Error ? err.message : "Could not download attachment",
      );
    } finally {
      setIsDownloading(false);
    }
  };

  const confirmDeleteAttachment = async () => {
    if (!task || isDeleting) return;
    setIsDeleting(true);
    setAttachmentMessage(null);
    try {
      const res = await fetch(`/api/tasks/${task.id}/attachment`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${localStorage.getItem("token") || ""}`,
        },
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(
          errData.detail ||
            errData.message ||
            "Failed to delete attachment from S3",
        );
      }

      // 1. Clear modal attachment state immediately
      setCurrentAttachment(null);
      setShowConfirmDelete(false);
      setAttachmentMessage({
        text: "Attachment deleted successfully.",
        isError: false,
      });

      // 2. Clean updated task state
      const data = await res.json().catch(() => ({}));
      const updatedTask: Task = {
        ...task,
        attachmentName: undefined,
        attachmentKey: undefined,
        ...(data.task || data),
      };
      updatedTask.attachmentName = undefined;
      updatedTask.attachmentKey = undefined;
      if (task) {
        task.attachmentName = undefined;
        task.attachmentKey = undefined;
      }

      // 3. Notify parent component to update state & invalidate query cache without opening Edit modal
      if (onAttachmentChange) {
        onAttachmentChange(updatedTask);
      } else if (onEdit) {
        onEdit(updatedTask);
      }
    } catch (err: unknown) {
      setShowConfirmDelete(false);
      setAttachmentMessage({
        text:
          err instanceof Error
            ? err.message
            : "Failed to delete attachment. Please retry.",
        isError: true,
      });
    } finally {
      setIsDeleting(false);
    }
  };

  // Lock background body scroll when modal is open
  useEffect(() => {
    if (isOpen && task) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen, task]);

  if (!isOpen || !task) return null;

  const isAdmin = currentUser?.role === "admin";
  const canUserUpdateTaskStatus =
    isAdmin ||
    (Boolean(currentUser?.id) && task.assigneeId === currentUser?.id);

  const assignee = members?.find((m) => m.id === task.assigneeId);
  const assigneeName =
    currentUser && task.assigneeId === currentUser.id
      ? `${currentUser.name} (You)`
      : assignee
        ? assignee.name
        : "Unassigned";
  const assigneeEmail =
    currentUser && task.assigneeId === currentUser.id
      ? currentUser.email
      : assignee?.email || "N/A";

  const formattedStartDate = task.startDate
    ? new Date(task.startDate).toString() !== "Invalid Date"
      ? new Date(task.startDate).toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        })
      : task.startDate
    : "Not set";

  const formattedDueDate = task.dueDate
    ? new Date(task.dueDate).toString() !== "Invalid Date"
      ? new Date(task.dueDate).toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        })
      : task.dueDate
    : "No due date";

  const formattedCreatedDate = task.createdAt
    ? new Date(task.createdAt).toString() !== "Invalid Date"
      ? new Date(task.createdAt).toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        })
      : task.createdAt
    : "N/A";

  const formattedUpdatedDate = task.updatedAt
    ? new Date(task.updatedAt).toString() !== "Invalid Date"
      ? new Date(task.updatedAt).toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        })
      : task.updatedAt
    : "N/A";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4 font-sans">
      <div className="w-full max-w-xl max-h-[90vh] flex flex-col rounded-2xl bg-white shadow-2xl border border-gray-100 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="shrink-0 flex justify-between items-start px-6 pt-6 pb-4 border-b border-gray-100">
          <div className="space-y-1 pr-4 min-w-0 flex-1">
            <h2 className="text-xl font-bold text-gray-900 leading-snug mt-1 break-all break-words">
              {task.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 text-gray-400 hover:text-gray-600 font-bold text-lg p-1 rounded-lg hover:bg-gray-100 transition"
          >
            ✕
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden px-6 py-5 space-y-6 min-h-0">
          {/* Badges Row */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-gray-500">Status:</span>
            {canUserUpdateTaskStatus && onUpdateStatus ? (
              <select
                value={task.status}
                onChange={async (e) => {
                  await onUpdateStatus(task, e.target.value);
                }}
                className="rounded-full bg-blue-50 text-blue-800 px-3 py-0.5 text-xs font-bold uppercase tracking-wider border border-blue-200 focus:outline-none cursor-pointer hover:border-blue-400"
              >
                {availableColumns ? (
                  availableColumns.map((col) => (
                    <option key={col.status} value={col.status}>
                      {col.label}
                    </option>
                  ))
                ) : (
                  <>
                    <option value="todo">TO DO</option>
                    <option value="in_progress">IN PROGRESS</option>
                    <option value="done">COMPLETED</option>
                    <option value="backlog">BACKLOG</option>
                  </>
                )}
              </select>
            ) : (
              <span className="rounded-full bg-blue-100 text-blue-800 px-3 py-0.5 text-xs font-bold uppercase tracking-wider border border-blue-200">
                {task.status.replace("_", " ")}
              </span>
            )}

            <span className="font-semibold text-gray-500 ml-2">Priority:</span>
            <span
              className={`rounded-full px-3 py-0.5 text-xs font-bold uppercase tracking-wider ${
                task.priority === "high"
                  ? "bg-red-100 text-red-700 border border-red-200"
                  : task.priority === "medium"
                    ? "bg-amber-100 text-amber-700 border border-amber-200"
                    : "bg-gray-100 text-gray-700 border border-gray-200"
              }`}
            >
              {task.priority}
            </span>
          </div>

          {/* Description */}
          <div className="space-y-1.5 min-w-0">
            <h3 className="text-xs font-bold text-gray-700 uppercase tracking-wider">
              Description
            </h3>
            <div className="rounded-xl bg-gray-50/80 p-4 border border-gray-100 text-sm text-gray-700 leading-relaxed whitespace-pre-wrap break-all break-words max-h-60 overflow-y-auto overflow-x-hidden">
              {task.description || "No task description provided."}
            </div>
          </div>

          {/* Task Details Grid */}
          <div className="grid grid-cols-2 gap-4 rounded-xl border border-gray-100 bg-white p-4 text-xs min-w-0">
            {/* Assignee */}
            <div className="space-y-1 min-w-0">
              <span className="font-medium text-gray-400 uppercase text-[10px] tracking-wider block">
                Assigned To
              </span>
              <div className="flex items-center space-x-2 min-w-0">
                <div className="h-7 w-7 shrink-0 rounded-full bg-gradient-to-br from-blue-600 to-indigo-700 text-white font-bold text-xs flex items-center justify-center uppercase shadow-xs">
                  {assigneeName.charAt(0)}
                </div>
                <div className="min-w-0">
                  <p className="font-bold text-gray-900 leading-tight break-words">
                    {assigneeName}
                  </p>
                  <p className="text-[11px] text-gray-500 break-all">
                    {assigneeEmail}
                  </p>
                </div>
              </div>
            </div>

            {/* Start Date */}
            <div className="space-y-1">
              <span className="font-medium text-gray-400 uppercase text-[10px] tracking-wider block">
                Start Date
              </span>
              <div className="flex items-center space-x-1.5 pt-1">
                <span className="text-base">🗓️</span>
                <span className="font-bold text-gray-900">
                  {formattedStartDate}
                </span>
              </div>
            </div>

            {/* Due Date */}
            <div className="space-y-1">
              <span className="font-medium text-gray-400 uppercase text-[10px] tracking-wider block">
                Due Date
              </span>
              <div className="flex items-center space-x-1.5 pt-1">
                <span className="text-base">📅</span>
                <span className="font-bold text-gray-900">
                  {formattedDueDate}
                </span>
              </div>
            </div>

            {/* Created Date */}
            <div className="space-y-1 border-t border-gray-100 pt-3">
              <span className="font-medium text-gray-400 uppercase text-[10px] tracking-wider block">
                Created Date
              </span>
              <p className="font-semibold text-gray-800">
                {formattedCreatedDate}
              </p>
            </div>

            {/* Updated Date */}
            <div className="space-y-1 border-t border-gray-100 pt-3">
              <span className="font-medium text-gray-400 uppercase text-[10px] tracking-wider block">
                Last Updated
              </span>
              <p className="font-semibold text-gray-800">
                {formattedUpdatedDate}
              </p>
            </div>
          </div>

          {/* Tags */}
          {task.tags && task.tags.length > 0 && (
            <div className="space-y-1.5">
              <h3 className="text-xs font-bold text-gray-700 uppercase tracking-wider">
                Tags
              </h3>
              <div className="flex flex-wrap gap-2">
                {task.tags.map((tag) => (
                  <span
                    key={tag}
                    className="max-w-full rounded-lg bg-blue-50 text-blue-700 border border-blue-100 px-2.5 py-1 text-xs font-semibold break-all break-words"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* File Attachment Section */}
          <div className="space-y-2 border-t border-gray-100 pt-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-gray-700 uppercase tracking-wider flex items-center gap-1.5">
                <span>📎</span> Task Attachment
              </h3>
            </div>

            {currentAttachment ? (
              <div className="flex items-center justify-between p-3 rounded-xl bg-gray-50 border border-gray-200">
                <div className="flex items-center space-x-2.5 overflow-hidden">
                  <span className="text-xl">📄</span>
                  <span className="text-xs font-medium text-gray-800 truncate max-w-[240px]">
                    {currentAttachment}
                  </span>
                </div>
                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    onClick={handleDownload}
                    disabled={isDownloading}
                    className="px-3 py-1.5 bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 rounded-lg text-xs font-semibold transition flex items-center gap-1"
                  >
                    {isDownloading ? "Signing..." : "📥 Download"}
                  </button>
                  {canManageAttachment && (
                    <button
                      type="button"
                      onClick={() => setShowConfirmDelete(true)}
                      className="px-2.5 py-1.5 text-red-600 hover:bg-red-50 rounded-lg text-xs font-semibold transition"
                      title="Remove from S3"
                    >
                      🗑️
                    </button>
                  )}
                </div>
              </div>
            ) : canManageAttachment ? (
              <div className="p-3 rounded-xl border border-dashed border-gray-300 bg-gray-50/50 hover:bg-gray-50 transition">
                <label className="flex items-center justify-center space-x-2 cursor-pointer">
                  <span className="text-sm">⬆️</span>
                  <span className="text-xs font-semibold text-gray-600 hover:text-blue-600">
                    {isUploading
                      ? "Uploading to S3..."
                      : "Attach PNG, PDF, or Log File"}
                  </span>
                  <input
                    type="file"
                    onChange={handleFileUpload}
                    disabled={isUploading}
                    className="hidden"
                  />
                </label>
                {uploadError && (
                  <p className="text-[11px] text-red-600 text-center mt-1.5 font-medium">
                    {uploadError}
                  </p>
                )}
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-gray-50/80 border border-gray-200 text-center">
                <p className="text-xs text-gray-400 italic">
                  No attachment uploaded for this task.
                </p>
              </div>
            )}
            {attachmentMessage && (
              <p
                className={`text-xs font-medium px-3 py-2 rounded-lg ${
                  attachmentMessage.isError
                    ? "bg-red-50 text-red-700 border border-red-200"
                    : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                }`}
              >
                {attachmentMessage.text}
              </p>
            )}
          </div>

          {/* Attachment Delete Confirmation Modal (Stacked z-[80] above Task Details) */}
          {showConfirmDelete && (
            <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs animate-in fade-in duration-150">
              <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-gray-100 space-y-4 animate-in zoom-in-95 duration-150">
                <div className="flex items-center space-x-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-50 text-red-600 text-lg border border-red-200">
                    ???
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-gray-900">
                      Delete Attachment
                    </h3>
                    <p className="text-xs text-gray-500 truncate max-w-[220px]">
                      {currentAttachment}
                    </p>
                  </div>
                </div>
                <p className="text-xs text-gray-600 leading-relaxed">
                  Are you sure you want to delete this attachment?
                </p>
                <div className="flex justify-end space-x-3 pt-2 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={() => setShowConfirmDelete(false)}
                    disabled={isDeleting}
                    className="rounded-xl border border-gray-300 px-4 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 transition cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={confirmDeleteAttachment}
                    disabled={isDeleting}
                    className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition shadow-sm cursor-pointer"
                  >
                    {isDeleting ? "Deleting..." : "Delete"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Footer Actions */}
        </div>

        <div className="shrink-0 flex justify-between items-center px-6 py-4 border-t border-gray-100 bg-white">
          <div>
            {currentUser?.role === "admin" && onDelete && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onDelete(task);
                }}
                className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-bold text-red-600 hover:bg-red-100 hover:text-red-700 transition"
              >
                🗑️ Delete Task
              </button>
            )}
          </div>
          <div className="flex items-center space-x-3">
            {currentUser?.role === "admin" && onEdit && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEdit(task);
                }}
                className="rounded-xl bg-blue-600 px-5 py-2.5 text-xs font-semibold text-white shadow-md shadow-blue-500/20 hover:bg-blue-700 transition"
              >
                Edit Task Details
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
