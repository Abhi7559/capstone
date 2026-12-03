# DEVOPS_ONBOARDING_INTEGRATION_PLAN.md

# DevOps Onboarding Specification & Architecture Blueprint
## Target: Internal Team Task Board (Team Hub) Capstone Project

---

## 1. Executive Summary & Purpose

The DevOps onboarding capstone does **not** introduce new product features. Instead, it wires the enterprise DevOps capabilities mastered in Sprint 1 directly into the existing **Internal Team Task Board (Team Hub)** full-stack application.

The target system must achieve four key operational milestones:
1. **Deterministic Cold-Start**: Starts reliably with zero manual intervention from a single `docker compose up`.
2. **Secrets Safety & Credential Hygiene**: No plaintext secrets, tokens, or private credentials stored in git-tracked files.
3. **Object Storage Integration (AWS S3 / LocalStack)**: Real user-facing file storage workflow.
4. **Asynchronous Event Processing**: Real application event producer triggering a background worker service running alongside the API and frontend in Docker Compose.

---

## 2. Scope & Genuine Application Choices

Per scope guidance, the integrations must be **genuine user-facing workflows**, not isolated test scripts.

### 2.1 Object Storage (S3 / LocalStack) Choice: **Task Attachments Workflow**
* **Trigger Action**: A team member or admin uploads a file attachment (document, design spec, screenshot, logs) to a specific Task.
* **Storage Target**: Dedicated S3 bucket `teamhub-task-attachments` (hosted on LocalStack for local development, AWS S3 for production).
* **Security**: Presigned upload URLs or backend streaming with mime-type validation and metadata indexing.
* **Access**: Authorized project members retrieve signed download URLs with short time-to-live (TTL).

### 2.2 Asynchronous Event Producer Choice: **Task Created / Status Updated**
* **Event Producer**: When a task is created or transitioned to `IN_PROGRESS` or `DONE`:
  - The API produces an event payload (`task.created` or `task.status_changed`) to an event queue / message broker (e.g., Redis Pub/Sub, Redis Streams, or AWS SQS on LocalStack).
* **Payload Structure**:
  ```json
  {
    "event_id": "uuid-v4",
    "event_type": "task.created",
    "timestamp": "2026-11-23T12:00:00Z",
    "data": {
      "task_id": "task-uuid",
      "project_id": "project-uuid",
      "title": "Build Pre-deploy Gate",
      "status": "todo",
      "priority": "high",
      "assignee_id": "user-uuid"
    }
  }
  ```

### 2.3 Background Worker Choice: **Event Consumer Service (`worker`)**
* **Service Definition**: Runs as a first-class service in `docker-compose.yml` (`teamhub_worker`).
* **Responsibilities**:
  1. Consumes `task.created` and `task.status_changed` events.
  2. Generates asynchronous notifications (e.g., email dispatch preparation, audit trail persistence in `project_activities`).
  3. Updates analytics aggregations without blocking the user-facing FastAPI HTTP response.

---

## 3. DevOps Architecture Flow

```
                           ┌───────────────────────────┐
                           │   Next.js 16 Frontend     │
                           │       (Port 3000)         │
                           └─────────────┬─────────────┘
                                         │ User Action (Create Task / Upload Attachment)
                                         ▼
                           ┌───────────────────────────┐
                           │      FastAPI Backend      │
                           │       (Port 8000)         │
                           └──────┬─────────────┬──────┘
                                  │             │
        1. Store Task & Metadata  │             │ 2. Store File / Get Presigned URL
                                  ▼             ▼
                      ┌───────────────┐     ┌────────────────────────┐
                      │  PostgreSQL   │     │  LocalStack S3 Bucket  │
                      │  (Port 5432)  │     │   (task-attachments)   │
                      └───────────────┘     └────────────────────────┘
                                  │
                                  │ 3. Produce Event ('task.created')
                                  ▼
                      ┌───────────────────────┐
                      │ Redis Pub/Sub / Queue │
                      │      (Port 6379)      │
                      └───────────┬───────────┘
                                  │
                                  │ 4. Consume Asynchronously
                                  ▼
                      ┌───────────────────────┐
                      │  Async Worker Service │
                      │   (teamhub_worker)    │
                      └───────────────────────┘
```

---

## 4. Docker Compose Multi-Service Architecture

The complete system will run via a unified `docker compose up` with 5 orchestrated services:

| Service Name | Container Name | Base Image / Context | Purpose |
| :--- | :--- | :--- | :--- |
| `postgres` | `teamhub_postgres` | `postgres:16-alpine` | Primary database with `pg_isready` healthcheck. |
| `redis` | `teamhub_redis` | `redis:7-alpine` | Cache, token revocation, and event message queue. |
| `localstack` / `s3` | `teamhub_localstack` | `localstack/localstack` | Local S3 emulation for task attachments with bucket auto-init. |
| `backend` | `teamhub_backend` | `./backend/Dockerfile` | FastAPI API with `scripts/pre_deployment.py` gate. |
| `worker` | `teamhub_worker` | `./backend/Dockerfile` | Event consumer running `python -m worker.consumer`. |
| `frontend` | `teamhub_frontend` | `./Dockerfile` | Next.js standalone application. |

---

## 5. Pre-Deployment Quality Gates & Secret Hygiene

### 5.1 Pre-Deployment Quality Gate (Enforced via `scripts/pre_deployment.py`)
Before the application starts accepting traffic, the following sequential gates must pass:
1. **Environment Validation**:
   - Uses the published `predeploy-runner` package's `verify_environment()` function.
   - Validates that mandatory keys exist and are non-empty.
   - Validates PostgreSQL and Redis URL schemes, hostnames, and port formats.
   - Required variable names are maintained in `scripts/pre_deployment.py`, not `pyproject.toml`.

### 5.2 Secret Hygiene Standards
- **Zero Plaintext Credentials in Git**: `.env` and sensitive files remain in `.gitignore`.
- **Environment Ingestion**: Services read config from environment variables injected by Docker Compose via `env_file: .env`.
- **AWS Credentials in Dev**: Default local dummy keys (`test`/`test`) pointed to LocalStack endpoint `http://localstack:4566`.

---

## 6. Implementation Milestones (Roadmap)

- [ ] **Milestone 1**: S3 Attachment Service Configuration
  - Add LocalStack S3 service to `docker-compose.yml`.
  - Add bucket initialization script for `teamhub-task-attachments`.
  - Integrate S3 client in backend storage service with presigned URL generation.
- [ ] **Milestone 2**: Event Producer in Task Service
  - Publish `task.created` / `task.updated` payload to Redis queue when tasks are created or transitioned.
- [ ] **Milestone 3**: Dedicated Asynchronous Worker Service
  - Implement `worker/consumer.py` that listens on the Redis event channel.
  - Add `worker` service block to `docker-compose.yml` reusing the backend image with command `python -m worker.consumer`.
- [ ] **Milestone 4**: End-to-End Single-Command Verification
  - Verify that running `docker compose up` brings up all 5 services cleanly with passing pre-deployment gates and working file attachments.
