import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/store/useAuthStore";
import type { ProjectActivity } from "@/types/project";
import type {
  CreateTaskInput,
  Task,
  TaskFilters,
  UpdateTaskInput,
} from "@/types/task";
import {
  apiEndpoint,
  extractErrorMessage,
  getAuthHeaders,
} from "@/utils/apiConfig";

async function fetchProjectTasks(
  projectId?: string,
  filters?: TaskFilters,
  userRole?: string,
  userId?: string,
): Promise<Task[]> {
  const params = new URLSearchParams();
  if (projectId && projectId !== "all") {
    params.append("projectId", projectId);
  }
  if (filters?.status && filters.status !== "all") {
    params.append("status", filters.status);
  }
  if (filters?.priority && filters.priority !== "all") {
    params.append("priority", filters.priority);
  }
  if (filters?.assigneeId && filters.assigneeId !== "all") {
    params.append("assigneeId", filters.assigneeId);
  }
  if (filters?.dueDate) {
    params.append("dueDate", filters.dueDate);
  }
  if (filters?.tag && filters.tag !== "all") {
    params.append("tag", filters.tag);
  }
  if (filters?.includeDeleted) {
    params.append("includeDeleted", "true");
  }
  if (filters?.deletedOnly) {
    params.append("deletedOnly", "true");
  }

  const response = await fetch(apiEndpoint(`/tasks?${params.toString()}`), {
    headers: getAuthHeaders({
      "x-user-role": userRole || "",
      "x-user-id": userId || "",
    }),
  });

  if (!response.ok) {
    throw new Error("Failed to fetch tasks from server");
  }

  return response.json();
}

async function fetchTaskById(
  taskId: string,
  userRole?: string,
  userId?: string,
): Promise<Task> {
  const response = await fetch(apiEndpoint(`/tasks/${taskId}`), {
    headers: getAuthHeaders({
      "x-user-role": userRole || "",
      "x-user-id": userId || "",
    }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(extractErrorMessage(err, "Task not found"));
  }

  return response.json();
}

async function createTaskRequest(
  input: CreateTaskInput,
  userRole?: string,
  userId?: string,
): Promise<Task> {
  const response = await fetch(apiEndpoint("/tasks"), {
    method: "POST",
    headers: getAuthHeaders({
      "Content-Type": "application/json",
      "x-user-role": userRole || "",
      "x-user-id": userId || "",
    }),
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(
      extractErrorMessage(err, "Failed to create task on server"),
    );
  }

  return response.json();
}

async function updateTaskRequest(
  taskId: string,
  input: UpdateTaskInput,
  userRole?: string,
  userId?: string,
): Promise<Task> {
  const response = await fetch(apiEndpoint(`/tasks/${taskId}`), {
    method: "PATCH",
    headers: getAuthHeaders({
      "Content-Type": "application/json",
      "x-user-role": userRole || "admin",
      "x-user-id": userId || "550e8400-e29b-41d4-a716-446655440000",
    }),
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(
      extractErrorMessage(err, "Failed to update task on server"),
    );
  }

  return response.json();
}

async function deleteTaskRequest(
  taskId: string,
  userRole?: string,
  userId?: string,
): Promise<void> {
  const response = await fetch(apiEndpoint(`/tasks/${taskId}`), {
    method: "DELETE",
    headers: getAuthHeaders({
      "x-user-role": userRole || "admin",
      "x-user-id": userId || "550e8400-e29b-41d4-a716-446655440000",
    }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(
      extractErrorMessage(err, "Failed to delete task on server"),
    );
  }
}

export function useTasks(projectId?: string, filters?: TaskFilters) {
  const currentUser = useAuthStore((state) => state.currentUser);

  return useQuery({
    queryKey: ["projectTasks", projectId || "all", filters, currentUser?.id],
    queryFn: () =>
      fetchProjectTasks(projectId, filters, currentUser?.role, currentUser?.id),
    enabled: Boolean(currentUser),
    refetchInterval: false,
  });
}

export const useProjectTasks = useTasks;

export function useTask(taskId: string) {
  const currentUser = useAuthStore((state) => state.currentUser);

  return useQuery({
    queryKey: ["task", taskId, currentUser?.id],
    queryFn: () => fetchTaskById(taskId, currentUser?.role, currentUser?.id),
    enabled: Boolean(taskId) && Boolean(currentUser),
  });
}

export function useCreateTask() {
  const queryClient = useQueryClient();
  const currentUser = useAuthStore((state) => state.currentUser);

  const mutation = useMutation({
    mutationFn: (input: CreateTaskInput) =>
      createTaskRequest(input, currentUser?.role, currentUser?.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["projectTasks"] });
      queryClient.invalidateQueries({ queryKey: ["dashboardData"] });
      queryClient.invalidateQueries({ queryKey: ["analyticsData"] });
    },
  });

  return {
    createTask: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: mutation.error ? (mutation.error as Error).message : null,
    reset: mutation.reset,
  };
}

export function useUpdateTask() {
  const queryClient = useQueryClient();
  const currentUser = useAuthStore((state) => state.currentUser);

  const mutation = useMutation({
    mutationFn: ({
      taskId,
      input,
    }: {
      taskId: string;
      input: UpdateTaskInput;
    }) => updateTaskRequest(taskId, input, currentUser?.role, currentUser?.id),
    onMutate: ({ taskId }) => {
      const taskQueries = queryClient.getQueriesData<Task[]>({
        queryKey: ["projectTasks"],
      });
      let previousStatus: Task["status"] | undefined;
      for (const [, tasks] of taskQueries) {
        if (Array.isArray(tasks)) {
          const match = tasks.find((t) => t.id === taskId);
          if (match) {
            previousStatus = match.status;
            break;
          }
        }
      }
      return { previousStatus };
    },
    onSuccess: (updatedTask, variables, context) => {
      queryClient.invalidateQueries({ queryKey: ["task", updatedTask.id] });
      queryClient.invalidateQueries({ queryKey: ["projectTasks"] });
      queryClient.invalidateQueries({ queryKey: ["dashboardData"] });
      queryClient.invalidateQueries({ queryKey: ["analyticsData"] });

      const prevStatus = context?.previousStatus;
      const statusChanged =
        Boolean(variables.input.status) &&
        (!prevStatus ||
          prevStatus.toLowerCase() !== updatedTask.status.toLowerCase());

      if (statusChanged && prevStatus) {
        queryClient.setQueryData<ProjectActivity[]>(
          ["projectActivities", updatedTask.projectId],
          (old) => {
            const optimistic: ProjectActivity = {
              id: `optimistic-${updatedTask.id}-${Date.now()}`,
              projectId: updatedTask.projectId,
              taskId: updatedTask.id,
              taskTitle: updatedTask.title,
              userId: currentUser?.id || "",
              userName: currentUser?.name || "You",
              fromStatus: prevStatus,
              toStatus: updatedTask.status,
              createdAt: new Date().toISOString(),
            };
            return [optimistic, ...(old || [])];
          },
        );
        // Reconcile optimistic entry with persisted PostgreSQL record once SQS worker commits
        setTimeout(() => {
          queryClient.invalidateQueries({
            queryKey: ["projectActivities", updatedTask.projectId],
          });
        }, 400);
        setTimeout(() => {
          queryClient.invalidateQueries({
            queryKey: ["projectActivities", updatedTask.projectId],
          });
        }, 1500);
      } else {
        queryClient.invalidateQueries({ queryKey: ["projectActivities"] });
      }
    },
  });

  return {
    updateTask: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: mutation.error ? (mutation.error as Error).message : null,
    reset: mutation.reset,
  };
}

async function fetchProjectActivities(
  projectId: string,
  userRole?: string,
  userId?: string,
): Promise<ProjectActivity[]> {
  const response = await fetch(
    apiEndpoint(`/projects/${projectId}/activities`),
    {
      headers: getAuthHeaders({
        "x-user-role": userRole || "admin",
        "x-user-id": userId || "550e8400-e29b-41d4-a716-446655440000",
      }),
    },
  );

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(
      extractErrorMessage(err, "Failed to fetch project activities"),
    );
  }

  return response.json();
}

export function useProjectActivities(projectId: string) {
  const currentUser = useAuthStore((state) => state.currentUser);

  return useQuery({
    queryKey: ["projectActivities", projectId],
    queryFn: () =>
      fetchProjectActivities(projectId, currentUser?.role, currentUser?.id),
    enabled: Boolean(projectId),
    staleTime: 0,
    refetchOnMount: "always",
  });
}

export function useDeleteTask() {
  const queryClient = useQueryClient();
  const currentUser = useAuthStore((state) => state.currentUser);

  const mutation = useMutation({
    mutationFn: (taskId: string) =>
      deleteTaskRequest(
        taskId,
        currentUser?.role || "admin",
        currentUser?.id || "550e8400-e29b-41d4-a716-446655440000",
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["projectTasks"] });
      queryClient.invalidateQueries({ queryKey: ["task"] });
      queryClient.invalidateQueries({ queryKey: ["dashboardData"] });
      queryClient.invalidateQueries({ queryKey: ["analyticsData"] });
      queryClient.invalidateQueries({ queryKey: ["projectActivities"] });
    },
  });

  return {
    deleteTask: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: mutation.error ? (mutation.error as Error).message : null,
  };
}

export function useRestoreTask() {
  const queryClient = useQueryClient();
  const currentUser = useAuthStore((state) => state.currentUser);

  const mutation = useMutation({
    mutationFn: async (taskId: string) => {
      const response = await fetch(apiEndpoint(`/tasks/${taskId}/restore`), {
        method: "POST",
        headers: getAuthHeaders({
          "Content-Type": "application/json",
          "x-user-role": currentUser?.role || "",
          "x-user-id": currentUser?.id || "",
        }),
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(extractErrorMessage(err, "Failed to restore task"));
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["projectTasks"] });
      queryClient.invalidateQueries({ queryKey: ["tasks"] });
      queryClient.invalidateQueries({ queryKey: ["task"] });
      queryClient.invalidateQueries({ queryKey: ["dashboardData"] });
      queryClient.invalidateQueries({ queryKey: ["analyticsData"] });
      queryClient.invalidateQueries({ queryKey: ["projectActivities"] });
    },
  });

  return {
    restoreTask: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: mutation.error ? (mutation.error as Error).message : null,
  };
}

export function usePermanentDeleteTask() {
  const queryClient = useQueryClient();
  const currentUser = useAuthStore((state) => state.currentUser);

  const mutation = useMutation({
    mutationFn: async (taskId: string) => {
      const response = await fetch(
        apiEndpoint(`/tasks/${taskId}?permanent=true`),
        {
          method: "DELETE",
          headers: getAuthHeaders({
            "x-user-role": currentUser?.role || "",
            "x-user-id": currentUser?.id || "",
          }),
        },
      );
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(
          extractErrorMessage(err, "Failed to permanently delete task"),
        );
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["projectTasks"] });
      queryClient.invalidateQueries({ queryKey: ["tasks"] });
      queryClient.invalidateQueries({ queryKey: ["dashboardData"] });
      queryClient.invalidateQueries({ queryKey: ["analyticsData"] });
      queryClient.invalidateQueries({ queryKey: ["projectActivities"] });
    },
  });

  return {
    permanentDeleteTask: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: mutation.error ? (mutation.error as Error).message : null,
  };
}
