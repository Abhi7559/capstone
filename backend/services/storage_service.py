"""
services/storage_service.py

Dedicated storage service wrapping boto3 for Amazon S3 and local Floci emulation.
Provides non-blocking async operations using asyncio.to_thread, presigned URL generation,
and typed domain exceptions.
"""

from __future__ import annotations

import asyncio
import logging
import os
from typing import BinaryIO, Dict, List, Optional, Union

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from core.config import settings
from exceptions.domain import EntityNotFoundException, ValidationException

logger = logging.getLogger("teamhub.storage")


class StorageService:
    """Encapsulates all AWS S3 object storage operations."""

    def __init__(self, bucket_name: Optional[str] = None):
        self.bucket_name = bucket_name or getattr(settings, "S3_BUCKET_NAME", "teamhub-task-attachments")
        self._client = None

    def _get_client(self):
        """Lazy-initialize authorized boto3 S3 client with Floci or real AWS endpoint.

        Relies on boto3 standard credential resolution for credentials and region,
        only specifying endpoint_url when custom emulation (Floci/LocalStack) is configured.
        """
        if self._client is None:
            endpoint_url = (
                os.getenv("AWS_S3_ENDPOINT_URL")
                or os.getenv("AWS_ENDPOINT_URL")
                or getattr(settings, "AWS_S3_ENDPOINT_URL", "")
                or getattr(settings, "AWS_ENDPOINT_URL", "")
            )

            client_kwargs = {
                "config": Config(
                    signature_version="s3v4",
                    s3={"addressing_style": "path"},
                    connect_timeout=3,
                    read_timeout=5,
                    retries={"max_attempts": 2},
                )
            }

            if endpoint_url:
                client_kwargs["endpoint_url"] = endpoint_url

            self._client = boto3.client("s3", **client_kwargs)
        return self._client

    # 1. Non-blocking upload with put_object
    async def put_object(
        self,
        key: str,
        data: Union[bytes, str],
        content_type: str = "application/octet-stream",
        metadata: Optional[Dict[str, str]] = None,
    ) -> Dict:
        """Upload raw bytes or string to S3 without blocking the async event loop."""
        client = self._get_client()
        body = data.encode("utf-8") if isinstance(data, str) else data
        meta = metadata or {}

        def _sync_put():
            return client.put_object(
                Bucket=self.bucket_name,
                Key=key,
                Body=body,
                ContentType=content_type,
                Metadata=meta,
            )

        try:
            return await asyncio.to_thread(_sync_put)
        except ClientError as e:
            logger.error("Failed to put object s3://%s/%s: %s", self.bucket_name, key, e)
            raise ValidationException(f"Failed to store file in object storage: {e}")

    # 2. Non-blocking upload from file object
    async def upload_fileobj(
        self,
        key: str,
        file_obj: BinaryIO,
        content_type: str = "application/octet-stream",
        metadata: Optional[Dict[str, str]] = None,
    ) -> None:
        """Upload from a file-like stream to S3 without blocking the async event loop."""
        client = self._get_client()
        extra_args = {"ContentType": content_type}
        if metadata:
            extra_args["Metadata"] = metadata

        def _sync_upload():
            client.upload_fileobj(
                Fileobj=file_obj,
                Bucket=self.bucket_name,
                Key=key,
                ExtraArgs=extra_args,
            )

        try:
            await asyncio.to_thread(_sync_upload)
        except ClientError as e:
            logger.error("Failed to upload fileobj s3://%s/%s: %s", self.bucket_name, key, e)
            raise ValidationException(f"Failed to stream file to object storage: {e}")

    # 3. Non-blocking download with get_object
    async def get_object(self, key: str) -> bytes:
        """Download object bytes from S3."""
        client = self._get_client()

        def _sync_get():
            try:
                response = client.get_object(Bucket=self.bucket_name, Key=key)
                return response["Body"].read()
            except ClientError as e:
                error_code = e.response.get("Error", {}).get("Code")
                if error_code in ("NoSuchKey", "404"):
                    raise EntityNotFoundException("Object", key)
                raise

        try:
            return await asyncio.to_thread(_sync_get)
        except EntityNotFoundException:
            raise
        except Exception as e:
            logger.error("Failed to get object s3://%s/%s: %s", self.bucket_name, key, e)
            raise ValidationException(f"Could not retrieve object: {e}")

    # 4. Generate presigned download URL
    async def generate_presigned_download_url(
        self,
        key: str,
        expires_in: int = 300,
        response_content_disposition: Optional[str] = None,
    ) -> str:
        """Generate a secure, temporary presigned GET URL for safe client downloading."""
        client = self._get_client()

        params = {"Bucket": self.bucket_name, "Key": key}
        if response_content_disposition:
            params["ResponseContentDisposition"] = response_content_disposition

        def _sync_presign():
            raw_url = client.generate_presigned_url(
                ClientMethod="get_object",
                Params=params,
                ExpiresIn=expires_in,
            )
            # If generated within Docker using floci host, convert to localhost for external browser access
            public_s3_host = os.getenv("PUBLIC_S3_ENDPOINT_URL") or "http://localhost:4566"
            if "http://floci:4566" in raw_url:
                raw_url = raw_url.replace("http://floci:4566", public_s3_host.rstrip("/"))
            return raw_url

        try:
            return await asyncio.to_thread(_sync_presign)
        except ClientError as e:
            logger.error("Failed to generate presigned download URL for %s: %s", key, e)
            raise ValidationException(f"Could not generate download URL: {e}")

    # 5. Head object metadata check
    async def head_object(self, key: str) -> Dict:
        """Fetch metadata and existence check for an S3 object without fetching bytes."""
        client = self._get_client()

        def _sync_head():
            try:
                response = client.head_object(Bucket=self.bucket_name, Key=key)
                return {
                    "content_length": response.get("ContentLength", 0),
                    "content_type": response.get("ContentType", "application/octet-stream"),
                    "last_modified": response.get("LastModified"),
                    "metadata": response.get("Metadata", {}),
                    "etag": response.get("ETag", "").strip('"'),
                }
            except ClientError as e:
                error_code = e.response.get("Error", {}).get("Code")
                if error_code in ("NoSuchKey", "404"):
                    raise EntityNotFoundException("Object", key)
                raise ValidationException(f"Failed to inspect object metadata: {e}")

        return await asyncio.to_thread(_sync_head)

    # 6. Delete a single object
    async def delete_object(self, key: str) -> None:
        """Delete an object from S3."""
        client = self._get_client()

        def _sync_delete():
            client.delete_object(Bucket=self.bucket_name, Key=key)

        try:
            await asyncio.to_thread(_sync_delete)
        except ClientError as e:
            logger.error("Failed to delete object s3://%s/%s: %s", self.bucket_name, key, e)
            raise ValidationException(f"Could not delete object from storage: {e}")

    # 6. Delete multiple objects
    async def delete_objects(self, keys: List[str]) -> None:
        """Batch delete multiple objects."""
        if not keys:
            return
        client = self._get_client()
        delete_dict = {"Objects": [{"Key": k} for k in keys]}

        def _sync_batch_delete():
            client.delete_objects(Bucket=self.bucket_name, Delete=delete_dict)

        try:
            await asyncio.to_thread(_sync_batch_delete)
        except ClientError as e:
            logger.error("Failed to batch delete objects: %s", e)
            raise ValidationException(f"Failed to delete objects: {e}")

    # 7. List objects with prefix and pagination
    async def list_objects(self, prefix: str = "", max_keys: int = 100) -> List[Dict]:
        """List objects under a prefix with continuation token pagination."""
        client = self._get_client()

        def _sync_list():
            objects = []
            paginator = client.get_paginator("list_objects_v2")
            for page in paginator.paginate(Bucket=self.bucket_name, Prefix=prefix, PaginationConfig={"MaxItems": max_keys}):
                for item in page.get("Contents", []):
                    objects.append({
                        "key": item["Key"],
                        "size": item["Size"],
                        "last_modified": item["LastModified"].isoformat(),
                    })
            return objects

        try:
            return await asyncio.to_thread(_sync_list)
        except ClientError as e:
            logger.error("Failed to list objects in s3://%s (prefix=%s): %s", self.bucket_name, prefix, e)
            raise ValidationException(f"Failed to list objects: {e}")


# Global singleton instance
storage_service = StorageService()
