import { z } from "zod";

export const multiStepProjectSchema = z
  .object({
    // Step 1: Project Information
    name: z
      .string()
      .min(3, "Project name must be at least 3 characters long")
      .max(50, "Project name must not exceed 50 characters"),
    description: z
      .string()
      .optional()
      .refine(
        (val) => !val || val.trim().length === 0 || val.trim().length >= 10,
        {
          message: "Description must be at least 10 characters if provided",
        },
      ),

    // Step 2: Team & Timeline
    memberIds: z.array(z.string()).optional(),
    startDate: z.string().optional(),
    endDate: z.string().optional(),

    // Step 3: Additional Details
    priority: z.enum(["low", "medium", "high"]),
    projectState: z.enum([
      "planning",
      "active",
      "on_hold",
      "completed",
      "archived",
    ]),
    budget: z
      .string()
      .optional()
      .refine(
        (val) => {
          if (!val || val.trim() === "") return true;
          const num = Number(val);
          return !Number.isNaN(num) && Number.isFinite(num) && num >= 0;
        },
        {
          message: "Estimation points must be a positive number (0 or greater)",
        },
      ),
    category: z.enum([
      "Engineering",
      "Product Design",
      "Marketing & Brand",
      "Operations",
      "Security & Compliance",
    ]),
  })
  .refine(
    (data) => {
      if (!data.startDate || !data.endDate) return true;
      return new Date(data.endDate) >= new Date(data.startDate);
    },
    {
      message: "Target completion date must be after or on the start date",
      path: ["endDate"],
    },
  );

export type MultiStepProjectInput = z.infer<typeof multiStepProjectSchema>;
