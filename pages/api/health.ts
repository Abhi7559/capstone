import type { NextApiRequest, NextApiResponse } from "next";
import { getFrontendSecrets } from "@/lib/secrets.server";

type HealthCheckResponse = {
  status: "healthy" | "degraded";
  timestamp: string;
  secretsManager: {
    status: "connected" | "cached" | "unreachable";
    secretId: string;
  };
};

/**
 * Server-only diagnostic endpoint.
 * Demonstrates safe server-side Secrets Manager integration without exposing secret values.
 */
export default async function handler(
  _req: NextApiRequest,
  res: NextApiResponse<HealthCheckResponse>,
) {
  const secretId = process.env.AWS_SECRET_ID || "team-hub/frontend";
  let secretsStatus: "connected" | "cached" | "unreachable" = "connected";

  try {
    const secrets = await getFrontendSecrets();
    if (secrets && (secrets.JWT_SECRET || secrets.NEXTAUTH_SECRET)) {
      secretsStatus = "connected";
    }
  } catch {
    secretsStatus = "unreachable";
  }

  return res.status(200).json({
    status: secretsStatus === "connected" ? "healthy" : "degraded",
    timestamp: new Date().toISOString(),
    secretsManager: {
      status: secretsStatus,
      secretId,
    },
  });
}
