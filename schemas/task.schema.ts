import { z } from "zod";

export const MAX_TAGS_PER_TASK = 10;
export const MAX_TAG_LENGTH = 15;

export function parseTaskTags(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

export const step1Schema = z.object({
  title: z
    .string()
    .min(1, "Title is required")
    .max(50, "Title must not exceed 50 characters"),
  description: z.string().min(1, "Description is required"),
  priority: z.enum(["low", "medium", "high"], {
    error: "Priority is required",
  }),
  status: z.string().optional(),
});

export const step2Schema = z.object({
  assigneeId: z.string().optional(),
  projectId: z.string().min(1, "Project is required"),
});

export const step3Schema = z.object({
  startDate: z.string().min(1, "Start date is required"),
  dueDate: z.string().min(1, "Due date is required"),
  tags: z
    .string()
    .optional()
    .refine(
      (val) => parseTaskTags(val).length <= MAX_TAGS_PER_TASK,
      `You can add at most ${MAX_TAGS_PER_TASK} tags per task`,
    )
    .refine(
      (val) => parseTaskTags(val).every((tag) => tag.length <= MAX_TAG_LENGTH),
      `Each tag must not exceed ${MAX_TAG_LENGTH} characters`,
    ),
});

export const createTaskSchema = step1Schema
  .merge(step2Schema)
  .merge(step3Schema)
  .refine(
    (data) =>
      !data.startDate || !data.dueDate || data.dueDate >= data.startDate,
    {
      message: "Due date must be on or after the start date",
      path: ["dueDate"],
    },
  );

export type MultiStepTaskFormValues = z.infer<typeof createTaskSchema>;
