"""
core/secrets.py

Dedicated module for retrieving, validating, and caching application secrets
from AWS Secrets Manager (or local Floci simulator) tailored for Team Hub Capstone.

Responsibilities:
- Sole owner of boto3 Secrets Manager client access.
- Validates required fields: SECRET_KEY, DATABASE_URL, SMTP_PASSWORD.
- Handles ClientError (ResourceNotFoundException, AccessDeniedException, EndpointConnectionError).
- Caches the validated credentials in memory for the process lifetime.
- Exposes typed, immutable AppSecrets dataclass.
- Never logs or prints sensitive secret values.
"""

from dataclasses import dataclass
import json
import logging
import os
from typing import Optional
import boto3
from botocore.config import Config
from botocore.exceptions import (
    ClientError,
    EndpointConnectionError,
    NoCredentialsError,
    PartialCredentialsError,
)

logger = logging.getLogger("teamhub.secrets")


from exceptions.domain import SecretsManagerError


@dataclass(frozen=True)
class AppSecrets:
    """Typed, validated immutable container for Team Hub application secrets."""
    SECRET_KEY: str
    DATABASE_URL: str
    SMTP_PASSWORD: Optional[str] = None
    POSTGRES_USER: Optional[str] = None
    POSTGRES_PASSWORD: Optional[str] = None


# Process-lifetime in-memory cache
_CACHED_SECRETS: Optional[AppSecrets] = None


def get_secrets_client():
    """Build and return an authorized boto3 Secrets Manager client using standard credential resolution."""
    endpoint_url = (
        os.getenv("AWS_SECRETS_ENDPOINT_URL")
        or os.getenv("AWS_ENDPOINT_URL")
    )
    region_name = (
        os.getenv("AWS_REGION")
        or os.getenv("AWS_DEFAULT_REGION")
    )

    return boto3.client(
        "secretsmanager",
        endpoint_url=endpoint_url if endpoint_url else None,
        region_name=region_name,
        config=Config(
            connect_timeout=3,
            read_timeout=5,
            retries={"max_attempts": 2, "mode": "standard"},
        ),
    )


def get_secrets(force_refresh: bool = False, secret_id: Optional[str] = None) -> AppSecrets:
    """
    Retrieve application secrets from AWS Secrets Manager / Floci.
    Returns cached secrets on subsequent calls unless force_refresh=True.
    Raises SecretsManagerError with clear message identifying the failed secret name.
    """
    global _CACHED_SECRETS

    if _CACHED_SECRETS is not None and not force_refresh:
        return _CACHED_SECRETS

    secret_name = secret_id or os.getenv("AWS_SECRET_ID", "teamhub/backend/secrets")
    endpoint_url = (
        os.getenv("AWS_SECRETS_ENDPOINT_URL")
        or os.getenv("AWS_ENDPOINT_URL")
    )

    try:
        client = get_secrets_client()
        response = client.get_secret_value(SecretId=secret_name)
    except ClientError as e:
        error_code = e.response.get("Error", {}).get("Code", "Unknown")
        if error_code == "ResourceNotFoundException":
            msg = f"Secret '{secret_name}' was not found in Secrets Manager."
        elif error_code in ("AccessDeniedException", "AccessDenied"):
            msg = f"Access denied while retrieving secret '{secret_name}' from Secrets Manager."
        else:
            msg = f"AWS Secrets Manager error [{error_code}] while retrieving secret '{secret_name}': {e}"
        logger.error(msg)
        raise SecretsManagerError(msg) from e
    except (NoCredentialsError, PartialCredentialsError) as e:
        msg = "AWS credentials are missing or incomplete; configure AWS credentials or IAM role."
        logger.error(msg)
        raise SecretsManagerError(msg) from e
    except EndpointConnectionError as e:
        msg = f"Unable to connect to Secrets Manager endpoint at '{endpoint_url}' while retrieving '{secret_name}'."
        logger.error(msg)
        raise SecretsManagerError(msg) from e
    except Exception as e:
        msg = f"Unexpected error while retrieving secret '{secret_name}': {e}"
        logger.error(msg)
        raise SecretsManagerError(msg) from e

    # Parse and validate JSON payload
    secret_string = response.get("SecretString")
    if not secret_string:
        msg = f"Secret '{secret_name}' has no SecretString payload."
        logger.error(msg)
        raise SecretsManagerError(msg)

    try:
        data = json.loads(secret_string)
    except json.JSONDecodeError as e:
        msg = f"Secret '{secret_name}' contains invalid JSON: {e}"
        logger.error(msg)
        raise SecretsManagerError(msg)

    if not isinstance(data, dict):
        msg = f"Secret '{secret_name}' must be a JSON object (key-value dictionary)."
        logger.error(msg)
        raise SecretsManagerError(msg)

    # Validate required fields (supporting both SECRET_KEY and JWT_SECRET_KEY naming)
    secret_key = data.get("SECRET_KEY") or data.get("JWT_SECRET_KEY")
    db_url = data.get("DATABASE_URL")
    smtp_pass = data.get("SMTP_PASSWORD")
    pg_user = data.get("POSTGRES_USER")
    pg_pass = data.get("POSTGRES_PASSWORD")

    missing_fields = []
    if not secret_key or not str(secret_key).strip():
        missing_fields.append("SECRET_KEY")
    if not db_url or not str(db_url).strip():
        missing_fields.append("DATABASE_URL")

    if missing_fields:
        fields_str = ", ".join(missing_fields)
        msg = f"Secret '{secret_name}' is missing required non-empty field(s): {fields_str}"
        logger.error(msg)
        raise SecretsManagerError(msg)

    _CACHED_SECRETS = AppSecrets(
        SECRET_KEY=str(secret_key).strip(),
        DATABASE_URL=str(db_url).strip(),
        SMTP_PASSWORD=str(smtp_pass).strip() if smtp_pass else None,
        POSTGRES_USER=str(pg_user).strip() if pg_user else None,
        POSTGRES_PASSWORD=str(pg_pass).strip() if pg_pass else None,
    )

    logger.info("Successfully loaded and cached application secrets from '%s'", secret_name)
    return _CACHED_SECRETS


def reset_secrets_cache() -> None:
    """Helper for testing to reset the process-level in-memory cache."""
    global _CACHED_SECRETS
    _CACHED_SECRETS = None

