export type UserRole = "admin" | "member";
export type MemberStatus = "active" | "invited" | "inactive";

export interface User {
  id: string; // UUID string
  name: string;
  email: string;
  role: UserRole;
  password?: string;
  status?: MemberStatus;
  designation?: string;
  joiningDate?: string;
  requiresPasswordChange?: boolean;
  token?: string;
  refreshToken?: string;
}

export interface AuthState {
  currentUser: User | null;
  isAuthenticated: boolean;
  isHydrated: boolean;
  login: (user: User) => void;
  logout: () => void;
  setHydrated: (hydrated: boolean) => void;
}

export interface InviteMemberInput {
  name: string;
  email: string;
  designation?: string;
  joiningDate?: string;
}

export interface InviteMemberResponse {
  member: User;
  temporaryPassword?: string;
  temporary_password?: string;
  tempPassword?: string;
  temp_password?: string;
  emailSent?: boolean;
  invitationToken?: string;
  signupUrl?: string;
  signup_url?: string;
  message?: string;
}
