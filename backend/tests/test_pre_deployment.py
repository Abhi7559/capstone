import pytest

from scripts import pre_deployment


def set_valid_environment(monkeypatch):
    monkeypatch.setenv(
        "DATABASE_URL",
        "postgresql+asyncpg://postgres:postgres@postgres:5432/postgres_db",
    )
    monkeypatch.setenv("REDIS_URL", "redis://redis:6379/0")
    monkeypatch.setenv("AWS_REGION", "us-east-1")
    monkeypatch.setenv("AWS_SECRETS_NAME", "teamhub/backend/secrets")
    monkeypatch.setenv("S3_BUCKET_NAME", "teamhub-task-attachments")


# ==============================================================================
# Environment Validation Tests
# ==============================================================================


def test_all_required_values_present(monkeypatch):
    set_valid_environment(monkeypatch)
    monkeypatch.setattr(pre_deployment, "load_dotenv", lambda *_args, **_kwargs: None)
    assert pre_deployment.validate_environment()


def test_custom_required_vars_all_present(monkeypatch):
    set_valid_environment(monkeypatch)
    assert pre_deployment.validate_environment(pre_deployment.DEFAULT_REQUIRED_VARS)


@pytest.mark.parametrize(
    ("removed_name", "empty_name"),
    [
        ("DATABASE_URL", None),
        ("REDIS_URL", None),
        (None, "DATABASE_URL"),
        (None, "REDIS_URL"),
    ],
)
def test_missing_or_empty_value_is_reported(
    monkeypatch,
    capsys,
    removed_name,
    empty_name,
):
    set_valid_environment(monkeypatch)
    monkeypatch.setattr(pre_deployment, "load_dotenv", lambda *_args, **_kwargs: None)
    if removed_name:
        monkeypatch.delenv(removed_name, raising=False)
    if empty_name:
        monkeypatch.setenv(empty_name, " ")

    assert not pre_deployment.validate_environment()
    error_output = capsys.readouterr().err
    name = removed_name or empty_name
    assert f"'{name}' is missing or empty" in error_output


def test_multiple_missing_values_are_reported(monkeypatch, capsys):
    monkeypatch.setattr(pre_deployment, "load_dotenv", lambda *_args, **_kwargs: None)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("REDIS_URL", raising=False)

    assert not pre_deployment.validate_environment()
    error_output = capsys.readouterr().err
    assert "'DATABASE_URL' is missing or empty" in error_output
    assert "'REDIS_URL' is missing or empty" in error_output


def test_optional_variable_omitted_does_not_fail(monkeypatch):
    set_valid_environment(monkeypatch)
    # OPTIONAL_FEATURE_FLAG is not in DEFAULT_REQUIRED_VARS
    monkeypatch.delenv("OPTIONAL_FEATURE_FLAG", raising=False)
    assert pre_deployment.validate_environment(pre_deployment.DEFAULT_REQUIRED_VARS)


# ==============================================================================
# URL Format & Scheme Validation Tests
# ==============================================================================


@pytest.mark.parametrize(
    ("url", "default_port", "hostname", "port"),
    [
        (
            "postgresql+asyncpg://postgres:secret@postgres:5432/postgres_db",
            5432,
            "postgres",
            5432,
        ),
        (
            "postgresql+asyncpg://postgres:secret@postgres/postgres_db",
            5432,
            "postgres",
            5432,
        ),
        ("redis://redis:6380/0", 6379, "redis", 6380),
        ("redis://redis/0", 6379, "redis", 6379),
    ],
)
def test_valid_url_extraction(url, default_port, hostname, port):
    assert pre_deployment.extract_host_and_port(
        url,
        default_port,
        "Service",
    ) == (hostname, port)


@pytest.mark.parametrize(
    "url",
    [
        "",
        "   ",
        "postgresql+asyncpg:///postgres_db",
        "redis://:6379/0",
        "postgresql+asyncpg://postgres:notaport/postgres_db",
        "redis://redis:70000/0",
        "not-a-url",
    ],
)
def test_invalid_url_is_rejected(url):
    with pytest.raises(ValueError):
        pre_deployment.extract_host_and_port(url, 5432, "Service")


@pytest.mark.parametrize(
    ("url", "service_name"),
    [
        ("http://postgres:5432/postgres_db", "PostgreSQL"),
        ("http://redis:6379/0", "Redis"),
    ],
)
def test_invalid_service_url_scheme_is_rejected(url, service_name):
    with pytest.raises(ValueError, match="must use one of these schemes"):
        pre_deployment.extract_host_and_port(url, 5432, service_name)


# ==============================================================================
# Main Pre-Deployment Gate CLI Lifecycle Tests
# ==============================================================================


def test_main_success_with_valid_environment(monkeypatch):
    set_valid_environment(monkeypatch)
    monkeypatch.setattr(pre_deployment, "load_dotenv", lambda *_args, **_kwargs: None)
    # Should complete without sys.exit
    pre_deployment.main()


def test_main_exits_when_required_variable_missing(monkeypatch):
    set_valid_environment(monkeypatch)
    monkeypatch.setattr(pre_deployment, "load_dotenv", lambda *_args, **_kwargs: None)
    monkeypatch.delenv("DATABASE_URL", raising=False)

    with pytest.raises(SystemExit) as exc_info:
        pre_deployment.main()
    assert exc_info.value.code == 1


def test_main_exits_when_url_format_is_invalid(monkeypatch):
    set_valid_environment(monkeypatch)
    monkeypatch.setattr(pre_deployment, "load_dotenv", lambda *_args, **_kwargs: None)
    monkeypatch.setenv("DATABASE_URL", "http://invalid-scheme:5432/db")

    with pytest.raises(SystemExit) as exc_info:
        pre_deployment.main()
    assert exc_info.value.code == 1
