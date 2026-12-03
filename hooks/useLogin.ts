import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/router";
import { signIn } from "next-auth/react";
import type { LoginCredentials } from "@/schemas/auth.schema";
import { useAuthStore } from "@/store/useAuthStore";
import type { User } from "@/types/auth";
import { apiEndpoint, getAuthHeaders } from "@/utils/apiConfig";

async function loginRequest(credentials: LoginCredentials): Promise<User> {
  const directUrl = apiEndpoint("/auth/login");
  const normalized = {
    email: credentials.email.trim().toLowerCase(),
    password: credentials.password,
  };
  try {
    const response = await fetch(directUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(normalized),
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      const errorMsg =
        err.detail ||
        (err.message && err.message !== "Unauthorized" ? err.message : null) ||
        "Invalid email or password. Please check your credentials.";
      throw new Error(errorMsg);
    }

    const data = await response.json();
    let user: User = data.user;

    // Retrieve user details via /auth/me router if not present in login response
    if (!user && data.accessToken) {
      try {
        const meRes = await fetch(apiEndpoint("/auth/me"), {
          headers: { Authorization: `Bearer ${data.accessToken}` },
        });
        if (meRes.ok) {
          user = await meRes.json();
        }
      } catch {
        // Continue to fallback if /auth/me fails
      }
    }

    if (!user) {
      user = {
        id: "",
        email: normalized.email,
        name: normalized.email.split("@")[0],
        role: "member",
        requiresPasswordChange: false,
      };
    }

    if (data.accessToken) {
      user.token = data.accessToken;
    }
    if (data.refreshToken) {
      user.refreshToken = data.refreshToken;
    }
    return user;
  } catch (err: any) {
    // If direct fetch fails (network error, CORS block, or invalid URL), fallback to Next.js API route proxy
    if (
      directUrl !== "/api/auth/login" &&
      (err.name === "TypeError" ||
        err.message?.includes("fetch") ||
        err.message?.includes("Failed"))
    ) {
      const fallbackRes = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(normalized),
      });
      if (fallbackRes.ok) {
        return await fallbackRes.json();
      }
      const errData = await fallbackRes.json().catch(() => ({}));
      const fallbackErrorMsg =
        errData.detail ||
        (errData.message && errData.message !== "Unauthorized"
          ? errData.message
          : null) ||
        "Invalid email or password. Please check your credentials.";
      throw new Error(fallbackErrorMsg);
    }
    throw err;
  }
}

export function useLogin() {
  const router = useRouter();
  const setLogin = useAuthStore((state) => state.login);

  const mutation = useMutation({
    mutationFn: async (credentials: LoginCredentials) => {
      const user = await loginRequest(credentials);
      // Run NextAuth in the background without blocking the UI navigation
      signIn("credentials", {
        redirect: false,
        email: credentials.email,
        password: credentials.password,
      }).catch(() => {});
      return user;
    },
    onSuccess: (user) => {
      setLogin(user);
      if (typeof document !== "undefined") {
        document.cookie = `auth_token=${encodeURIComponent(user.token || "active")}; path=/; max-age=604800; SameSite=Lax`;
      }
      if (!user.requiresPasswordChange) {
        window.location.href = "/dashboard";
      }
    },
  });

  return {
    login: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: mutation.error ? (mutation.error as Error).message : null,
    isSuccess: mutation.isSuccess,
  };
}

async function changePasswordRequest(data: {
  email?: string;
  currentPassword: string;
  newPassword: string;
  confirmPassword?: string;
}): Promise<User> {
  const directUrl = apiEndpoint("/auth/change-password");
  const headers = getAuthHeaders({ "Content-Type": "application/json" });
  const payload = {
    currentPassword: data.currentPassword,
    newPassword: data.newPassword,
    email: data.email,
  };

  try {
    const response = await fetch(directUrl, {
      method: "PATCH",
      headers,
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      const message =
        err.detail ||
        err.message ||
        (Array.isArray(err.detail)
          ? err.detail.map((d: any) => d.msg).join(", ")
          : null) ||
        "Failed to update password";
      throw new Error(message);
    }

    const resData = await response.json();
    return resData.user || resData;
  } catch (err: any) {
    if (
      directUrl !== "/api/auth/change-password" &&
      (err.name === "TypeError" ||
        err.message?.includes("fetch") ||
        err.message?.includes("Failed to fetch") ||
        err.message?.includes("NetworkError"))
    ) {
      const fallbackRes = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (fallbackRes.ok) {
        return await fallbackRes.json();
      }
      const errData = await fallbackRes.json().catch(() => ({}));
      throw new Error(
        errData.message || errData.detail || "Failed to update password",
      );
    }
    throw err;
  }
}

export function useChangePassword() {
  const mutation = useMutation({
    mutationFn: changePasswordRequest,
  });

  return {
    changePassword: mutation.mutateAsync,
    isLoading: mutation.isPending,
    error: mutation.error ? (mutation.error as Error).message : null,
    isSuccess: mutation.isSuccess,
  };
}
