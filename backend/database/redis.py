from typing import Optional
from redis.asyncio import Redis, ConnectionPool
from core.config import settings
from core.logger import logger

# Global Redis connection pool and client instances
_redis_pool: Optional[ConnectionPool] = None
_redis_client: Optional[Redis] = None


async def init_redis() -> Redis:
    """
    Initialize the asynchronous Redis connection pool and client.
    Ensures initialization does not create duplicate pools if already initialized.
    """
    global _redis_pool, _redis_client
    if _redis_client is None:
        _redis_pool = ConnectionPool.from_url(
            settings.REDIS_URL,
            decode_responses=True,
            socket_connect_timeout=2.0,
            socket_timeout=2.0,
        )
        _redis_client = Redis(connection_pool=_redis_pool)
        logger.info("Initialized asynchronous Redis connection pool.")
    return _redis_client


def get_redis_client() -> Redis:
    """
    Return a shared asynchronous Redis client instance.
    If not initialized yet, creates an instance lazily for backward compatibility.
    """
    global _redis_pool, _redis_client
    if _redis_client is None:
        _redis_pool = ConnectionPool.from_url(
            settings.REDIS_URL,
            decode_responses=True,
            socket_connect_timeout=2.0,
            socket_timeout=2.0,
        )
        _redis_client = Redis(connection_pool=_redis_pool)
    return _redis_client


async def get_redis() -> Redis:
    """
    FastAPI dependency that returns the initialized asynchronous Redis client.
    Ensures the client is initialized before being returned.
    """
    client = get_redis_client()
    return client


async def close_redis() -> None:
    """
    Gracefully close the Redis client and release its connection pool.
    Safe to call multiple times during application shutdown.
    """
    global _redis_pool, _redis_client
    if _redis_client is not None:
        try:
            await _redis_client.aclose()
        except Exception as exc:
            logger.warning("Error closing Redis client: %s", exc)
        finally:
            _redis_client = None

    if _redis_pool is not None:
        try:
            await _redis_pool.disconnect()
        except Exception as exc:
            logger.warning("Error disconnecting Redis pool: %s", exc)
        finally:
            _redis_pool = None
    logger.info("Closed Redis connection pool.")


async def blacklist_token(token: str, expires_in_seconds: int) -> None:
    """
    Store token in Redis blacklist with an expiration time.
    Fails safely if Redis is unreachable in development.
    """
    if expires_in_seconds <= 0:
        return

    try:
        redis = get_redis_client()
        key = f"blacklist:{token}"
        await redis.set(key, "revoked", ex=expires_in_seconds)
    except Exception as exc:
        logger.warning("Failed to blacklist token in Redis: %s", exc)


async def is_token_blacklisted(token: str) -> bool:
    """
    Check if a token exists in the Redis blacklist.
    Returns False if Redis is unreachable.
    """
    try:
        redis = get_redis_client()
        key = f"blacklist:{token}"
        return bool(await redis.exists(key))
    except Exception as exc:
        logger.warning("Failed to check Redis token blacklist: %s", exc)
        return False


async def store_refresh_token(
    user_id: str,
    jti: str,
    expires_in_seconds: int,
    raw_token: Optional[str] = None,
) -> None:
    """
    Store active refresh token record in Redis:
    1. refresh_token:<user_id> -> stores the raw refresh token (or "active") with TTL.
    2. userid:<user_id> -> user session tracking key.
    3. refresh_token:<user_id>:<jti> -> backward-compatible whitelist key.
    """
    if expires_in_seconds <= 0:
        return

    try:
        redis = get_redis_client()
        token_val = raw_token or "active"

        # Key 1: refresh_token:<user_id> -> holds raw token string with TTL
        key_user_rt = f"refresh_token:{user_id}"
        await redis.set(key_user_rt, token_val, ex=expires_in_seconds)

        # Key 2: userid:<user_id> -> user tracking key
        key_user = f"userid:{user_id}"
        await redis.set(key_user, token_val, ex=expires_in_seconds)

        # Key 3: refresh_token:<user_id>:<jti> -> backward compatibility for jti verification
        key_jti = f"refresh_token:{user_id}:{jti}"
        await redis.set(key_jti, "active", ex=expires_in_seconds)
    except Exception as exc:
        logger.warning("Failed to store refresh token in Redis: %s", exc)


async def is_refresh_token_active(user_id: str, jti: str) -> bool:
    """
    Check if the refresh token key exists and is active in Redis.
    Checks either refresh_token:<user_id>:<jti> or refresh_token:<user_id>.
    Returns False if Redis is unreachable or key does not exist.
    """
    try:
        redis = get_redis_client()
        key_jti = f"refresh_token:{user_id}:{jti}"
        val = await redis.get(key_jti)
        if val == "active":
            return True

        key_user = f"refresh_token:{user_id}"
        val_user = await redis.get(key_user)
        return bool(val_user)
    except Exception as exc:
        logger.warning("Failed to check refresh token in Redis: %s", exc)
        return False


async def revoke_refresh_token(user_id: str, jti: str) -> bool:
    """
    Delete refresh token keys from Redis upon logout or rotation.
    """
    try:
        redis = get_redis_client()
        await redis.delete(
            f"refresh_token:{user_id}:{jti}",
            f"refresh_token:{user_id}",
            f"userid:{user_id}",
        )
        return True
    except Exception as exc:
        logger.warning("Failed to revoke refresh token in Redis: %s", exc)
        return False


async def revoke_all_user_refresh_tokens(user_id: str) -> int:
    """
    Delete all active refresh tokens belonging to a specific user (e.g. upon password reset).
    """
    try:
        redis = get_redis_client()
        await redis.delete(
            f"refresh_token:{user_id}",
            f"userid:{user_id}",
        )
        pattern = f"refresh_token:{user_id}:*"
        count = 0
        if hasattr(redis, "keys"):
            keys = await redis.keys(pattern)
            if keys:
                for k in keys:
                    await redis.delete(k)
                    count += 1
        return count
    except Exception as exc:
        logger.warning("Failed to revoke all refresh tokens for user %s: %s", user_id, exc)
        return 0


async def invalidate_dashboard_cache(project_id: Optional[str] = None) -> None:
    """
    Purge cached dashboard KPIs and analytics from Redis.
    Matches keys: `kpi:dashboard:*` and `kpi:analytics:*`.
    Safely fails without raising exceptions if Redis is not configured or offline.
    """
    try:
        redis = get_redis_client()
        # Scan and delete keys matching dashboard and analytics patterns
        patterns = ["kpi:dashboard:*", "kpi:analytics:*"]
        if project_id:
            patterns.append(f"kpi:project:{project_id}:*")

        deleted_count = 0
        for pattern in patterns:
            # Handle both redis-py (keys) and test mock objects
            if hasattr(redis, "keys"):
                keys = await redis.keys(pattern)
                if keys:
                    for k in keys:
                        await redis.delete(k)
                        deleted_count += 1
            elif hasattr(redis, "delete"):
                # Direct pattern or mock key
                await redis.delete(pattern)
                deleted_count += 1
        logger.info("Invalidated %d Redis dashboard/analytics cache keys.", deleted_count)
    except Exception as exc:
        logger.warning("Failed to invalidate dashboard cache in Redis: %s", exc)


async def store_invitation_token(email: str, token: str, expires_in_seconds: int = 259200) -> None:
    """
    Store an invited member's signup token in Redis with TTL (default 3 days = 259200s).
    Enables instant validation, single-use enforcement, and token revocation.
    """
    try:
        redis = get_redis_client()
        clean_email = email.strip().lower()
        key = f"invite_token:{clean_email}"
        await redis.set(key, token, ex=expires_in_seconds)
        logger.info("Stored invitation token in Redis for email: %s", clean_email)
    except Exception as exc:
        logger.warning("Failed to store invitation token in Redis for %s: %s", email, exc)


async def get_invitation_token(email: str) -> Optional[str]:
    """Retrieve the stored invitation token for an email from Redis."""
    try:
        redis = get_redis_client()
        clean_email = email.strip().lower()
        key = f"invite_token:{clean_email}"
        return await redis.get(key)
    except Exception as exc:
        logger.warning("Failed to retrieve invitation token from Redis for %s: %s", email, exc)
        return None


async def revoke_invitation_token(email: str) -> bool:
    """
    Delete invitation token from Redis upon successful signup (ensures single-use).
    """
    try:
        redis = get_redis_client()
        clean_email = email.strip().lower()
        key = f"invite_token:{clean_email}"
        await redis.delete(key)
        logger.info("Revoked invitation token from Redis for email: %s", clean_email)
        return True
    except Exception as exc:
        logger.warning("Failed to revoke invitation token in Redis for %s: %s", email, exc)
        return False