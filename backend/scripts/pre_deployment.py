"""Pre-Deployment Safety Gate Script.

Uses your published package: predeploy-runner (https://pypi.org/project/predeploy-runner/).
Validates mandatory environment variables before application startup.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv
from predeploy_runner import verify_environment

# Ensure backend root is on Python path
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

# Mandatory variables required for Team Hub backend to operate
DEFAULT_REQUIRED_VARS: list[str] = [
    "DATABASE_URL",
    "REDIS_URL",
    "AWS_REGION",
    "AWS_SECRETS_NAME",
    "S3_BUCKET_NAME",
]


def extract_host_and_port(url: str, default_port: int, service_name: str) -> tuple[str, int]:
    """Extract and validate host and port using urllib.parse.urlsplit.

    Validates URL scheme, hostname, and port range (1-65535).
    """
    if not url or not url.strip():
        raise ValueError(f"{service_name} URL is empty.")

    parsed = urlsplit(url)
    if service_name == "PostgreSQL":
        if parsed.scheme not in ("postgresql", "postgresql+asyncpg", "postgres"):
            raise ValueError(
                f"{service_name} URL must use one of these schemes: postgresql, postgresql+asyncpg, postgres"
            )
    elif service_name == "Redis":
        if parsed.scheme not in ("redis", "rediss"):
            raise ValueError(
                f"{service_name} URL must use one of these schemes: redis, rediss"
            )

    hostname = parsed.hostname
    if not hostname:
        raise ValueError(f"Could not extract hostname from {service_name} URL: '{url}'")

    port = parsed.port if parsed.port is not None else default_port
    if not (1 <= port <= 65535):
        raise ValueError(f"Invalid port: {port}")
    return hostname, port


def validate_environment(required_vars: list[str] | None = None) -> bool:
    """Validate mandatory environment variables using published predeploy-runner.

    Returns True if all required variables are set and non-empty; False otherwise.
    """
    vars_to_check = required_vars if required_vars is not None else [
        "DATABASE_URL",
        "REDIS_URL",
    ]

    is_valid, missing = verify_environment(vars_to_check)
    empty = [v for v in vars_to_check if v not in missing and not os.environ.get(v, "").strip()]
    all_missing = sorted(set(missing + empty))

    if all_missing:
        for var in all_missing:
            print(f"[ERROR] Required variable '{var}' is missing or empty.", file=sys.stderr)
        return False

    return True


def main() -> None:
    """Pre-deployment gate entrypoint executed upon container startup."""
    print("==============================================================")
    print("==> [Pre-Deployment Gate] Validating Environment Variables")
    print("==============================================================")

    # 1. Load local .env only if the file exists on disk
    env_file = ROOT_DIR / ".env"
    if env_file.is_file():
        load_dotenv(env_file)

    # 2. Support AWS_SECRET_ID alias for AWS_SECRETS_NAME if present
    if not os.environ.get("AWS_SECRETS_NAME") and os.environ.get("AWS_SECRET_ID"):
        os.environ["AWS_SECRETS_NAME"] = os.environ["AWS_SECRET_ID"]

    # 3. Validate mandatory environment variables
    if not validate_environment(DEFAULT_REQUIRED_VARS):
        print("\n[BLOCKED] Pre-deployment validation failed: missing or empty required variables.", file=sys.stderr)
        sys.exit(1)

    # 4. Validate database & redis URL formats
    db_url = os.environ.get("DATABASE_URL", "")
    redis_url = os.environ.get("REDIS_URL", "")

    try:
        if db_url:
            extract_host_and_port(db_url, 5432, "PostgreSQL")
        if redis_url:
            extract_host_and_port(redis_url, 6379, "Redis")
    except ValueError as err:
        print(f"\n[BLOCKED] URL format validation failed: {err}", file=sys.stderr)
        sys.exit(1)

    print(f"[SUCCESS] All {len(DEFAULT_REQUIRED_VARS)} required variables are set and validated.")
    print("\n=== [READY] All pre-deployment checks passed successfully! ===")


if __name__ == "__main__":
    main()
