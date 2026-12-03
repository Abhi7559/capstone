import "server-only";

import {
  GetSecretValueCommand,
  type GetSecretValueCommandOutput,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";

/**
 * lib/secrets.server.ts
 *
 * Dedicated Server-Only module for retrieving, validating, and caching
 * secrets from AWS Secrets Manager (or local Floci/LocalStack emulator).
 *
 * Enforced as server-only via `import "server-only"`.
 * Any attempt to import this into client-side code will fail at build-time.
 */

export interface AppFrontendSecrets {
  JWT_SECRET: string;
  NEXTAUTH_SECRET?: string;
  BACKEND_API_TOKEN?: string;
  [key: string]: string | undefined;
}

// In-memory process lifetime cache
let cachedSecrets: AppFrontendSecrets | null = null;
let inflightPromise: Promise<AppFrontendSecrets> | null = null;

/**
 * Dedicated Secrets Manager Client factory.
 * Reads configuration from server-side environment variables without hardcoding.
 */
function createSecretsClient(): SecretsManagerClient {
  const endpoint =
    process.env.AWS_SECRETS_ENDPOINT_URL ||
    process.env.FLOCI_ENDPOINT_URL ||
    undefined;
  const region =
    process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1";
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID || "test";
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY || "test";

  return new SecretsManagerClient({
    endpoint,
    region,
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
  });
}

/**
 * Retrieve secrets from AWS Secrets Manager / Floci.
 * - Caches successfully retrieved secrets in process memory for the lifetime of the process.
 * - Deduplicates concurrent requests so only one AWS API call occurs.
 * - Validates non-empty secret values safely without printing secret values to logs.
 */
export async function getFrontendSecrets(
  forceRefresh = false,
): Promise<AppFrontendSecrets> {
  if (cachedSecrets && !forceRefresh) {
    return cachedSecrets;
  }

  // Prevent duplicate concurrent requests while an operation is already in flight
  if (inflightPromise && !forceRefresh) {
    return inflightPromise;
  }

  const secretId = process.env.AWS_SECRET_ID || "team-hub/frontend";
  const client = createSecretsClient();

  inflightPromise = (async () => {
    let response: GetSecretValueCommandOutput | null = null;
    try {
      const command = new GetSecretValueCommand({ SecretId: secretId });
      response = await client.send(command);
    } catch (error: unknown) {
      const err = error as { name?: string; message?: string; code?: string };
      const errorName = err?.name || "UnknownError";
      let message = `Failed to retrieve secret '${secretId}': ${err?.message || String(error)}`;

      if (errorName === "ResourceNotFoundException") {
        message = `Secret '${secretId}' was not found in Secrets Manager.`;
      } else if (
        errorName === "AccessDeniedException" ||
        errorName === "AccessDenied"
      ) {
        message = `Access denied while retrieving secret '${secretId}'.`;
      } else if (
        err?.code === "ECONNREFUSED" ||
        err?.message?.includes("fetch failed") ||
        err?.message?.includes("connect")
      ) {
        message = `Unable to connect to Secrets Manager endpoint while retrieving '${secretId}'.`;
      }

      // Do NOT cache failures
      cachedSecrets = null;
      throw new Error(message);
    } finally {
      inflightPromise = null;
    }

    if (!response || !response.SecretString) {
      throw new Error(`Secret '${secretId}' returned an empty SecretString.`);
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(response.SecretString) as Record<string, unknown>;
    } catch (parseErr) {
      throw new Error(
        `Secret '${secretId}' contains invalid JSON: ${(parseErr as Error).message}`,
      );
    }

    if (typeof parsed !== "object" || parsed === null) {
      throw new Error(
        `Secret '${secretId}' payload must be a valid JSON key-value object.`,
      );
    }

    // Ensure at least one required security token is present and non-empty
    const rawJwt = parsed.JWT_SECRET ?? parsed.NEXTAUTH_SECRET;
    const jwtKey = typeof rawJwt === "string" ? rawJwt.trim() : "";
    if (!jwtKey) {
      throw new Error(
        `Secret '${secretId}' is missing required non-empty field: JWT_SECRET or NEXTAUTH_SECRET`,
      );
    }

    cachedSecrets = parsed as AppFrontendSecrets;
    return cachedSecrets;
  })();

  return inflightPromise;
}

/**
 * Resets process cache (useful for testing and reload cycles).
 */
export function resetSecretsCache(): void {
  cachedSecrets = null;
  inflightPromise = null;
}
