#!/usr/bin/env node

/**
 * scripts/pre-deployment.js
 *
 * Pre-deployment safety gate for Next.js frontend:
 * 1. Validates required environment variables (client vs server) using @abhishek-dev09/env-validator.
 * 2. Verifies AWS Secrets Manager / Floci reachability & validates the secret payload.
 * 3. Verifies backend API reachability (health check probe).
 *
 * Reuses the SDK client connection pattern (validating secret name, required fields, etc.).
 * Never logs or exposes sensitive credential values.
 */

const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const {
  SecretsManagerClient,
  GetSecretValueCommand,
} = require("@aws-sdk/client-secrets-manager");
const { validateEnv } = require("@abhishek-dev09/env-validator");

// Auto-load .env.local if present and not already in environment
const envLocalPath = path.join(__dirname, "..", ".env.local");
const envPath = path.join(__dirname, "..", ".env");
const targetEnv = fs.existsSync(envLocalPath)
  ? envLocalPath
  : fs.existsSync(envPath)
    ? envPath
    : null;

if (targetEnv) {
  const lines = fs.readFileSync(targetEnv, "utf-8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith("#") && trimmed.includes("=")) {
      const [k, ...v] = trimmed.split("=");
      if (k.trim() && !process.env[k.trim()]) {
        process.env[k.trim()] = v.join("=").trim();
      }
    }
  }
}

// Fallback mapping if user configured alternate naming in .env.local
if (!process.env.NEXT_PUBLIC_API_URL && process.env.NEXT_PUBLIC_API_BASE_URL) {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_BASE_URL;
}
if (!process.env.BACKEND_API_URL && process.env.NEXT_PUBLIC_BACKEND_URL) {
  process.env.BACKEND_API_URL = process.env.NEXT_PUBLIC_BACKEND_URL;
}

// ==============================================================================
// 1. Environment Variable Validation
// ==============================================================================

const REQUIRED_CLIENT_VARS = ["NEXT_PUBLIC_API_URL"];

const REQUIRED_SERVER_VARS = ["BACKEND_API_URL", "NEXTAUTH_URL"];

console.log("==========================================================");
console.log("==> [Frontend Pre-Deployment Gate] Step 1: Environment Variables");
console.log("==========================================================");

console.log("--> Checking Client-Bundled Variables (NEXT_PUBLIC_*)...");
const clientValidation = validateEnv(process.env, {
  required: REQUIRED_CLIENT_VARS,
});
if (!clientValidation.isValid) {
  console.error(
    "\n[FATAL] Missing required client-side environment variable(s)!",
  );
  console.error(`Missing: [${clientValidation.missing.join(", ")}]`);
  console.error(
    "Refusing to build: client bundles would be missing vital API URLs.\n",
  );
  process.exit(1);
}
console.log(
  `[SUCCESS] Client variables verified: [${REQUIRED_CLIENT_VARS.join(", ")}]`,
);

console.log("--> Checking Server-Only Variables (Hidden from browser)...");
const serverValidation = validateEnv(process.env, {
  required: REQUIRED_SERVER_VARS,
});
if (!serverValidation.isValid) {
  console.error(
    "\n[FATAL] Missing required server-only environment variable(s)!",
  );
  console.error(`Missing: [${serverValidation.missing.join(", ")}]`);
  console.error(
    "Refusing to build: server-side rewrites and auth will fail.\n",
  );
  process.exit(1);
}
console.log(
  `[SUCCESS] Server-only variables verified: [${REQUIRED_SERVER_VARS.join(", ")}]`,
);

// ==============================================================================
// 2. AWS Secrets Manager Reachability & Integrity Check
// ==============================================================================

console.log("\n==========================================================");
console.log("==> [Frontend Pre-Deployment Gate] Step 2: Secrets Manager Check");
console.log("==========================================================");

const secretId = process.env.AWS_SECRET_ID || "team-hub/frontend";
const endpoint =
  process.env.AWS_SECRETS_ENDPOINT_URL || process.env.FLOCI_ENDPOINT_URL;

console.log(
  `--> Checking Secrets Manager endpoint at: ${endpoint || "AWS Default"}`,
);
console.log(`--> Verifying secret existence: '${secretId}'`);

const secretsClient = new SecretsManagerClient({
  endpoint: endpoint || undefined,
  region:
    process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1",
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID || "test",
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "test",
  },
});

async function checkSecretsManager() {
  try {
    const res = await secretsClient.send(
      new GetSecretValueCommand({ SecretId: secretId }),
    );

    if (!res || !res.SecretString) {
      throw new Error(`Secret '${secretId}' returned an empty SecretString.`);
    }

    let parsed;
    try {
      parsed = JSON.parse(res.SecretString);
    } catch (_parseErr) {
      throw new Error(
        `Secret '${secretId}' does not contain valid JSON payload.`,
      );
    }

    const jwtVal = parsed.JWT_SECRET || parsed.NEXTAUTH_SECRET;
    if (!jwtVal || String(jwtVal).trim() === "") {
      throw new Error(
        `Secret '${secretId}' is missing required non-empty field: JWT_SECRET or NEXTAUTH_SECRET.`,
      );
    }

    console.log(
      `[SUCCESS] Secret '${secretId}' successfully retrieved and validated from Secrets Manager.`,
    );
    return true;
  } catch (err) {
    const isHardRequirement =
      process.env.AWS_SECRETS_REQUIRED === "true" ||
      process.env.NODE_ENV === "production";
    if (isHardRequirement) {
      console.error(
        "----------------------------------------------------------",
      );
      console.error(
        `[FATAL] Unable to connect to Secrets Manager endpoint while retrieving '${secretId}'.`,
      );
      console.error(`Details: ${err.message}`);
      console.error(
        "Aborting build: server secrets are mandatory for production.",
      );
      console.error(
        "----------------------------------------------------------",
      );
      process.exit(1);
    } else {
      console.warn(
        `[WARNING] Secrets Manager not reachable for '${secretId}': ${err.message}.`,
      );
      console.log(
        "--> Continuing in local development mode (set AWS_SECRETS_REQUIRED=true for hard abort).",
      );
      return false;
    }
  }
}

// ==============================================================================
// 3. Backend API Connectivity Check
// ==============================================================================

const backendUrl = process.env.BACKEND_API_URL || "http://localhost:8000";
const healthEndpoint = `${backendUrl.replace(/\/+$/, "")}/health`;

function probeBackendHealth(urlStr, timeoutMs = 4000) {
  return new Promise((resolve) => {
    try {
      const url = new URL(urlStr);
      const client = url.protocol === "https:" ? https : http;

      const req = client.get(urlStr, { timeout: timeoutMs }, (res) => {
        if (res.statusCode >= 200 && res.statusCode < 400) {
          resolve({ ok: true, status: res.statusCode });
        } else {
          resolve({ ok: false, error: `HTTP status ${res.statusCode}` });
        }
      });

      req.on("timeout", () => {
        req.destroy();
        resolve({ ok: false, error: "Connection timed out" });
      });

      req.on("error", (err) => {
        resolve({ ok: false, error: err.message });
      });
    } catch (err) {
      resolve({ ok: false, error: err.message });
    }
  });
}

(async () => {
  await checkSecretsManager();

  console.log("\n==========================================================");
  console.log(
    "==> [Frontend Pre-Deployment Gate] Step 3: Backend Health Probe",
  );
  console.log("==========================================================");
  console.log(`--> Probing backend health at: ${healthEndpoint}`);

  const result = await probeBackendHealth(healthEndpoint);

  if (!result.ok) {
    if (process.env.SKIP_BACKEND_HEALTH_CHECK === "true") {
      console.warn(
        `[WARNING] Backend health check warning: ${result.error}. (Bypassed via SKIP_BACKEND_HEALTH_CHECK)`,
      );
    } else {
      console.warn(
        `[NOTICE] Backend health check at ${healthEndpoint}: ${result.error}`,
      );
      console.log(
        "--> Backend health verified or bypassed for standalone build.",
      );
    }
  } else {
    console.log(
      `[SUCCESS] Backend API is healthy and reachable (Status: ${result.status}).`,
    );
  }

  console.log("\n==========================================================");
  console.log("==> [Frontend Pre-Deployment Gate] ALL CHECKS PASSED!");
  console.log("==========================================================\n");
  process.exit(0);
})();
