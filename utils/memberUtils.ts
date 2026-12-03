import type { User } from "@/types/auth";

/**
 * Returns true only when the member has completed account activation
 * (status is active and initial password change is no longer pending).
 */
export function isMemberActive(
  member?: Pick<User, "status" | "requiresPasswordChange"> | null,
): boolean {
  if (!member) return false;
  const normalizedStatus = (member.status || "active").toLowerCase();
  return normalizedStatus === "active" && !member.requiresPasswordChange;
}

/**
 * Returns the standardized display label for a member's account status.
 */
export function getMemberStatusLabel(
  member?: Pick<User, "status" | "requiresPasswordChange"> | null,
): "Active" | "Inactive" {
  return isMemberActive(member) ? "Active" : "Inactive";
}
