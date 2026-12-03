# Backend API Documentation (Task Board API)

## Base URL Prefix
[**Base URL:** `https://workstream-backend-1rr8.onrender.com/task_management/api/v1`](https://workstream-backend-1rr8.onrender.com/task_management/api/v1)

- **Interactive Swagger UI:** https://workstream-backend-1rr8.onrender.com/docs
- **Alternative Redoc:** https://workstream-backend-1rr8.onrender.com/redoc
- **OpenAPI Specification (JSON):** https://workstream-backend-1rr8.onrender.com/task_management/api/v1/openapi.json

## Credentials
Admin: Email: [admin@teamboard.com](mailto:admin@teamboard.com)
password: Admin@123

## Database connection
```text
Host: postgresql://teamhub_vj36_user:bvBLm7q49dlLVmOZdXQ7edLUpsOONPOB@dpg-dbi6hb6tlv9c7390ga9g-a.oregon-postgres.render.com/teamhub_vj36
User: teamhub_vj36_user
Password: bvBLm7q49dlLVmOZdXQ7edLUpsOONPOB
Database: teamhub_vj36
```

## 1.4 Standard API Response Models
The following response structures are the standardized formats for API success and error responses implemented by the centralized exception handlers (`exceptions/handlers.py`).

### Standard Success Response
Used for successful operations that return a standard response envelope.
```json
{
  "success": true,
  "message": "Operation completed successfully.",
  "data": {
    "id": "550e8400-e29b-41d4-a716-446655440000"
  }
}
```

HTTP Status Codes:
200 OK
– Request completed successfully.
201 Created
– A new resource was created.

### Standard Error Response
Used when an API request fails. All error responses across all endpoints follow this standardized JSON schema:
```json
{
  "status_code": 401,
  "success": false,
  "message": "Unauthorized",
  "detail": "Authorization credentials missing or invalid.",
  "error": {
    "code": "UNAUTHORIZED "
  }
}
```

### Standard HTTP Error Status Codes & Response Envelopes

#### `400 Bad Request`
**When Triggered:** Malformed request, missing business logic rule, or invalid parameters.
```json
{
  "status_code": 400,
  "success": false,
  "message": "Bad Request",
  "detail": "Invalid operation or dueDate must be greater than or equal to startDate",
  "error": {
    "code": "VALIDATION_ERROR"
  }
}
```

#### `401 Unauthorized`
**When Triggered:** Missing, expired, or invalid Bearer authentication credentials in the Authorization header.
```json
{
  "status_code": 401,
  "success": false,
  "message": "Unauthorized",
  "detail": "Could not validate credentials",
  "error": {
    "code": "UNAUTHORIZED"
  }
}
```

#### `403 Forbidden`
**When Triggered:** Insufficient role permissions (e.g., standard member attempting an Admin action).
```json
{
  "status_code": 403,
  "success": false,
  "message": "Forbidden",
  "detail": "Insufficient permissions. Admin role required.",
  "error": {
    "code": "FORBIDDEN"
  }
}
```

#### `404 Not Found`
**When Triggered:** Target entity (Project, Task, Member, or S3 Attachment) does not exist.
```json
{
  "status_code": 404,
  "success": false,
  "message": "Task not found",
  "detail": "Task with identifier '770e8400-e29b-41d4-a716-446655440000' not found.",
  "error": {
    "code": "TASK_NOT_FOUND",
    "details": {
      "entity": "Task",
      "identifier": "770e8400-e29b-41d4-a716-446655440000"
    }
  }
}
```

#### `409 Conflict`
**When Triggered:** State conflict or duplicate unique entity (e.g., member email already exists in workspace).
```json
{
  "status_code": 409,
  "success": false,
  "message": "Conflict",
  "detail": "Member already exists with this email address.",
  "error": {
    "code": "DUPLICATE_ENTITY"
  }
}
```

#### `422 Unprocessable Entity`
**When Triggered:** Request body or query parameter failed Pydantic schema validation.
```json
{
  "status_code": 422,
  "success": false,
  "message": "Validation Error",
  "detail": [
    {
      "loc": [
        "body",
        "title"
      ],
      "msg": "Title must not be blank",
      "type": "value_error"
    }
  ],
  "error": {
    "code": "REQUEST_VALIDATION_ERROR",
    "details": {
      "invalid_fields": [
        "title"
      ]
    }
  }
}
```

#### `500 Internal Server Error`
**When Triggered:** Unexpected runtime exception handled gracefully by the centralized error handler.
```json
{
  "status_code": 500,
  "success": false,
  "message": "Internal Server Error",
  "detail": "An unexpected server error occurred. Please try again later.",
  "error": {
    "code": "INTERNAL_SERVER_ERROR"
  }
}
```

#### `503 Service Unavailable`
**When Triggered:** Required backing dependency (PostgreSQL database or Redis cache) is unreachable.
```json
{
  "status_code": 503,
  "success": false,
  "message": "Service Unavailable",
  "detail": "Database or Redis service connection failure.",
  "error": {
    "code": "SERVICE_UNAVAILABLE"
  }
}
```

---

# Grouped API Routers

## 2.1 Health Router
**Purpose:** System health, dependency connectivity checks (PostgreSQL & Redis), and uptime monitoring.
**Router Prefix URL:** `https://workstream-backend-1rr8.onrender.com/task_management/api/v1/health`

### `GET` /task_management/api/v1/health
**Summary:** Service Health
**Description:** Checks PostgreSQL and Redis connectivity for operational monitoring.

**Headers:** None (Public endpoint)

**Responses & Status Codes:**
#### Status Code `200` (All required services are healthy and connected.)
```json
{
  "status": "string",
  "timestamp": "2026-11-30T10:00:00Z",
  "services": {
    "database": "string",
    "redis": "string"
  }
}
```

#### Status Code `503` (Service unavailable: one or more required dependencies are disconnected.)
```json
{
  "status": "string",
  "timestamp": "2026-11-30T10:00:00Z",
  "services": {
    "database": "string",
    "redis": "string"
  }
}
```

## 2.2 Authentication Router
**Purpose:** User login, token refresh, password changes, signup, and user identity.
**Router Prefix URL:** `https://workstream-backend-1rr8.onrender.com/task_management/api/v1/auth`

### `POST` /task_management/api/v1/auth/login
**Summary:** User Login
**Description:** Authenticate user with email and password, returning JWT access token and refresh token. User profile is retrieved via GET /auth/me.

**Headers:** `Authorization: Bearer <access_token>`

**Request Body (`application/json`):**
```json
{
  "email": "user@example.com",
  "password": "string"
}
```

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "accessToken": "string",
  "refreshToken": "string",
  "tokenType": "bearer",
  "accessTokenExpiresIn": 900,
  "refreshTokenExpiresIn": 604800
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `PATCH` /task_management/api/v1/auth/change-password
**Summary:** Change Password
**Description:** Update user password and clear forced password rotation flag via PATCH.

**Headers:** `Authorization: Bearer <access_token>`

**Request Body (`application/json`):**
```json
{
  "email": "user@example.com",
  "currentPassword": "string",
  "newPassword": "string"
}
```

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "message": "Password updated successfully",
  "user": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "name": "string",
    "email": "user@example.com",
    "role": "string",
    "status": "string",
    "designation": "string",
    "requiresPasswordChange": false
  }
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `POST` /task_management/api/v1/auth/signup
**Summary:** Invited Member Signup
**Description:** Set new password and activate account for invited member using invitation link.

**Headers:** `Authorization: Bearer <access_token>`

**Request Body (`application/json`):**
```json
{
  "email": "user@example.com",
  "newPassword": "string",
  "token": "string"
}
```

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "message": "Password updated successfully",
  "user": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "name": "string",
    "email": "user@example.com",
    "role": "string",
    "status": "string",
    "designation": "string",
    "requiresPasswordChange": false
  }
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `POST` /task_management/api/v1/auth/refresh
**Summary:** Refresh Access Token
**Description:** Exchange a valid refresh token for a newly signed access token and rotated refresh token.

**Headers:** `Authorization: Bearer <access_token>`

**Request Body (`application/json`):**
```json
{
  "refreshToken": "string"
}
```

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "accessToken": "string",
  "refreshToken": "string",
  "tokenType": "Bearer",
  "accessTokenExpiresIn": 900,
  "refreshTokenExpiresIn": 604800
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `POST` /task_management/api/v1/auth/logout
**Summary:** Logout User
**Description:** Invalidate current access token by blacklisting it in Redis, and revoke active refresh token.

**Headers:** `Authorization: Bearer <access_token>`

**Request Body (`application/json`):**
```json
{
  "refreshToken": "string"
}
```

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "message": "string"
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `GET` /task_management/api/v1/auth/me
**Summary:** Get Current User Profile
**Description:** Returns public profile and avatar of the currently authenticated user based on bearer token.

**Headers:** `Authorization: Bearer <access_token>`

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "email": "user@example.com",
  "name": "string",
  "role": "string",
  "status": "string",
  "designation": "string",
  "avatar": "string",
  "createdAt": "string"
}
```

## 2.3 Members Router
**Purpose:** Workspace member directory, user onboarding, profile updates, member deletion, and invitations.
**Router Prefix URL:** `https://workstream-backend-1rr8.onrender.com/task_management/api/v1/members`

### `GET` /task_management/api/v1/members
**Summary:** List Workspace Members
**Description:** Retrieves workspace members and their public profile information. Password hashes are never returned.

**Headers:** `Authorization: Bearer <access_token>`

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
[
  {
    "name": "string",
    "email": "user@example.com",
    "role": "member",
    "status": "active",
    "designation": "string",
    "joiningDate": "2026-11-30",
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "requiresPasswordChange": true,
    "createdAt": "2026-11-30T10:00:00Z",
    "updatedAt": "2026-11-30T10:00:00Z"
  }
]
```

### `POST` /task_management/api/v1/members/invite
**Summary:** Invite Member
**Description:** Admin creates a new member account, assigns a temporary password, and dispatches an invitation email via BackgroundTasks.

**Headers:** `Authorization: Bearer <access_token>`

**Request Body (`application/json`):**
```json
{
  "name": "string",
  "email": "user@example.com",
  "designation": "string",
  "joiningDate": "2026-11-30"
}
```

**Responses & Status Codes:**
#### Status Code `201` (Successful Response)
```json
{
  "message": "Invitation sent successfully",
  "member": {
    "name": "string",
    "email": "user@example.com",
    "role": "member",
    "status": "active",
    "designation": "string",
    "joiningDate": "2026-11-30",
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "requiresPasswordChange": true,
    "createdAt": "2026-11-30T10:00:00Z",
    "updatedAt": "2026-11-30T10:00:00Z"
  },
  "invitationToken": "string",
  "signupUrl": "string",
  "temporaryPassword": "string"
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `PATCH` /task_management/api/v1/members/{id}
**Summary:** Update Member Profile
**Description:** Updates a member's profile. Admin can update all; member can update own profile.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Request Body (`application/json`):**
```json
{
  "name": "string",
  "email": "user@example.com",
  "designation": "string",
  "role": "string",
  "currentPassword": "string",
  "newPassword": "string"
}
```

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "name": "string",
  "email": "user@example.com",
  "role": "member",
  "status": "active",
  "designation": "string",
  "joiningDate": "2026-11-30",
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "requiresPasswordChange": true,
  "createdAt": "2026-11-30T10:00:00Z",
  "updatedAt": "2026-11-30T10:00:00Z"
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `DELETE` /task_management/api/v1/members/{id}
**Summary:** Delete Member
**Description:** Deletes a member. Restricted to Admin users. Protects the last remaining admin.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "success": true,
  "message": "Member deleted successfully."
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### Resend Invitation Endpoint
**Purpose:** Resends an onboarding invitation email with an invitation token to a pending member.
**Router Prefix URL:** `https://workstream-backend-1rr8.onrender.com/task_management/api/v1/members/invite`

#### `POST` /task_management/api/v1/members/invite
**Description:** Creates or updates a pending member invitation and delivers an email with temporary credentials and a direct signup link.
**Headers:** `Authorization: Bearer <admin_access_token>`
**Request Body (`application/json`):**
```json
{
  "name": "Alex Member",
  "email": "alex.member@example.com",
  "designation": "QA Engineer",
  "joining_date": "2026-12-01"
}
```

**Responses & Status Codes:**
**Status Code `201 Created`:**
```json
{
  "message": "Invitation sent successfully",
  "member": {
    "id": "e8b5a034-7128-4e59-bb0e-c253f5d5e231",
    "name": "Alex Member",
    "email": "alex.member@example.com",
    "role": "member",
    "status": "inactive",
    "designation": "QA Engineer",
    "joining_date": "2026-12-01",
    "requires_password_change": true
  },
  "invitation_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "signup_url": "https://workstream-backend-1rr8.onrender.com/signup?email=alex.member@example.com&token=...",
  "temporary_password": "Member@d9e3f1a2"
}
```

**Status Code `409 Conflict` (Email already belongs to an active member):**
```json
{
  "status_code": 409,
  "success": false,
  "message": "Conflict",
  "detail": "Member already exists with this email address.",
  "error": {
    "code": "DUPLICATE_ENTITY"
  }
}
```

## 2.4 Projects Router
**Purpose:** Project management, member assignment, activities, lifecycle, and dynamic Kanban column configuration.
**Router Prefix URL:** `https://workstream-backend-1rr8.onrender.com/task_management/api/v1/projects`

### `GET` /task_management/api/v1/projects
**Summary:** List Projects
**Description:** Retrieve projects visible to the authenticated user. Supports pagination (page, pageSize) and filters (status, category, search).

**Headers:** `Authorization: Bearer <access_token>`

**Query Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `page` | `string` | No | Page number (1-based) |
| `pageSize` | `string` | No | Page size |
| `status` | `string` | No | Project status filter |
| `category` | `string` | No | Project category filter |
| `search` | `string` | No | Search by project name |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "items": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "string",
      "description": "string",
      "status": "planning",
      "category": "string",
      "priority": "low",
      "startDate": "2026-11-30",
      "dueDate": "2026-11-30",
      "endDate": "2026-11-30",
      "previousStatus": "planning",
      "isDeleted": false,
      "progress": 0,
      "createdBy": "550e8400-e29b-41d4-a716-446655440000",
      "createdAt": "2026-11-30T10:00:00Z",
      "updatedAt": "2026-11-30T10:00:00Z",
      "memberIds": [
        "550e8400-e29b-41d4-a716-446655440000"
      ],
      "members": [
        {
          "id": "550e8400-e29b-41d4-a716-446655440000",
          "name": "string",
          "email": "string",
          "role": "string"
        }
      ],
      "kanbanColumns": [
        {
          "label": "Code Review"
        }
      ]
    }
  ],
  "pagination": {
    "totalItems": 1,
    "page": 1,
    "pageSize": 1,
    "totalPages": 1,
    "hasNextPage": true,
    "hasPrevPage": true
  }
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `POST` /task_management/api/v1/projects
**Summary:** Create Project
**Description:** Creates a new project and assigns members. Restricted to Admin users.

**Headers:** `Authorization: Bearer <access_token>`

**Request Body (`application/json`):**
```json
{
  "name": "string",
  "description": "",
  "status": "planning",
  "category": "Engineering",
  "department": "string",
  "priority": "medium",
  "startDate": "2026-11-30",
  "dueDate": "2026-11-30",
  "endDate": "2026-11-30",
  "memberIds": [
    "550e8400-e29b-41d4-a716-446655440000"
  ]
}
```

**Responses & Status Codes:**
#### Status Code `201` (Successful Response)
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "name": "string",
  "description": "string",
  "status": "planning",
  "category": "string",
  "priority": "low",
  "startDate": "2026-11-30",
  "dueDate": "2026-11-30",
  "endDate": "2026-11-30",
  "previousStatus": "planning",
  "isDeleted": false,
  "progress": 0,
  "createdBy": "550e8400-e29b-41d4-a716-446655440000",
  "createdAt": "2026-11-30T10:00:00Z",
  "updatedAt": "2026-11-30T10:00:00Z",
  "memberIds": [
    "550e8400-e29b-41d4-a716-446655440000"
  ],
  "members": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "string",
      "email": "string",
      "role": "string"
    }
  ],
  "kanbanColumns": [
    {
      "label": "Code Review"
    }
  ]
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `GET` /task_management/api/v1/projects/{id}
**Summary:** Get Project Details
**Description:** Retrieve project details by ID. Accessible to Admin or assigned project members.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "name": "string",
  "description": "string",
  "status": "planning",
  "category": "string",
  "priority": "low",
  "startDate": "2026-11-30",
  "dueDate": "2026-11-30",
  "endDate": "2026-11-30",
  "previousStatus": "planning",
  "isDeleted": false,
  "progress": 0,
  "createdBy": "550e8400-e29b-41d4-a716-446655440000",
  "createdAt": "2026-11-30T10:00:00Z",
  "updatedAt": "2026-11-30T10:00:00Z",
  "memberIds": [
    "550e8400-e29b-41d4-a716-446655440000"
  ],
  "members": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "string",
      "email": "string",
      "role": "string"
    }
  ],
  "kanbanColumns": [
    {
      "label": "Code Review"
    }
  ]
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `PATCH` /task_management/api/v1/projects/{id}
**Summary:** Update Project
**Description:** Partially updates project details, status, or member assignments. Restricted to Admin users.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Request Body (`application/json`):**
```json
{
  "name": "string",
  "description": "string",
  "status": "planning",
  "category": "Engineering",
  "department": "string",
  "priority": "low",
  "startDate": "2026-11-30",
  "dueDate": "2026-11-30",
  "endDate": "2026-11-30",
  "previousStatus": "planning",
  "memberIds": [
    "550e8400-e29b-41d4-a716-446655440000"
  ],
  "kanbanColumns": [
    {
      "label": "Code Review"
    }
  ]
}
```

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "name": "string",
  "description": "string",
  "status": "planning",
  "category": "string",
  "priority": "low",
  "startDate": "2026-11-30",
  "dueDate": "2026-11-30",
  "endDate": "2026-11-30",
  "previousStatus": "planning",
  "isDeleted": false,
  "progress": 0,
  "createdBy": "550e8400-e29b-41d4-a716-446655440000",
  "createdAt": "2026-11-30T10:00:00Z",
  "updatedAt": "2026-11-30T10:00:00Z",
  "memberIds": [
    "550e8400-e29b-41d4-a716-446655440000"
  ],
  "members": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "string",
      "email": "string",
      "role": "string"
    }
  ],
  "kanbanColumns": [
    {
      "label": "Code Review"
    }
  ]
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `DELETE` /task_management/api/v1/projects/{id}
**Summary:** Delete Project
**Description:** Deletes a project and cascades removal to linked tasks and memberships. Restricted to Admin users.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "success": true,
  "message": "Project deleted successfully."
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `POST` /task_management/api/v1/projects/{id}/restore
**Summary:** Restore Project
**Description:** Restores a soft-deleted project. Restricted to Admin users.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "name": "string",
  "description": "string",
  "status": "planning",
  "category": "string",
  "priority": "low",
  "startDate": "2026-11-30",
  "dueDate": "2026-11-30",
  "endDate": "2026-11-30",
  "previousStatus": "planning",
  "isDeleted": false,
  "progress": 0,
  "createdBy": "550e8400-e29b-41d4-a716-446655440000",
  "createdAt": "2026-11-30T10:00:00Z",
  "updatedAt": "2026-11-30T10:00:00Z",
  "memberIds": [
    "550e8400-e29b-41d4-a716-446655440000"
  ],
  "members": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "name": "string",
      "email": "string",
      "role": "string"
    }
  ],
  "kanbanColumns": [
    {
      "label": "Code Review"
    }
  ]
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `GET` /task_management/api/v1/projects/{id}/activities
**Summary:** Get Project Activities
**Description:** Returns project activity records in descending creation-time order.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
[
  {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "projectId": "550e8400-e29b-41d4-a716-446655440000",
    "taskId": "550e8400-e29b-41d4-a716-446655440000",
    "taskTitle": "string",
    "userId": "550e8400-e29b-41d4-a716-446655440000",
    "userName": "string",
    "fromStatus": "string",
    "toStatus": "string",
    "createdAt": "2026-11-30T10:00:00Z"
  }
]
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### Dynamic Kanban Columns Sub-Router
**Purpose:** Custom Kanban board column lifecycle management, allowing adding custom workflow stages, reordering, and deleting custom columns.
**Router Prefix URL:** `https://workstream-backend-1rr8.onrender.com/task_management/api/v1/projects/{id}/columns`

#### `GET` /task_management/api/v1/projects/{id}/columns
**Summary:** Get Project Columns
**Description:** Retrieve all Kanban columns configured for this project in display order.

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string (UUID)` | Yes | Unique identifier of the project |

**Responses & Status Codes:**
##### Status Code `200 OK`
```json
[
  {
    "id": "col-1",
    "status": "todo",
    "label": "TO DO",
    "order": 1,
    "is_custom": false
  },
  {
    "id": "col-2",
    "status": "in_progress",
    "label": "IN PROGRESS",
    "order": 2,
    "is_custom": false
  },
  {
    "id": "col-3",
    "status": "done",
    "label": "COMPLETED",
    "order": 3,
    "is_custom": false
  }
]
```

##### Status Code `404 Not Found`
```json
{
  "status_code": 404,
  "success": false,
  "message": "Project not found",
  "detail": "Project with identifier '{id}' not found.",
  "error": {
    "code": "PROJECT_NOT_FOUND"
  }
}
```

#### `POST` /task_management/api/v1/projects/{id}/columns
**Summary:** Create Custom Column
**Description:** Add a new custom column stage to this project Kanban board.

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string (UUID)` | Yes | Unique identifier of the project |

**Request Body (`application/json`):**
```json
{
  "label": "Quality Assurance",
  "status": "qa_review",
  "order": 3
}
```

**Responses & Status Codes:**
##### Status Code `201 Created`
```json
{
  "id": "col-4a5b-6c7d",
  "status": "qa_review",
  "label": "Quality Assurance",
  "order": 3,
  "is_custom": true
}
```

##### Status Code `400 Bad Request`
```json
{
  "status_code": 400,
  "success": false,
  "message": "Bad Request",
  "detail": "Column with status 'qa_review' already exists.",
  "error": {
    "code": "VALIDATION_ERROR"
  }
}
```

#### `PUT` /task_management/api/v1/projects/{id}/columns/reorder
**Summary:** Reorder Project Columns
**Description:** Reorder custom columns. Standard columns (TO DO, IN PROGRESS, COMPLETED) remain fixed in their logical positions.

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string (UUID)` | Yes | Unique identifier of the project |

**Request Body (`application/json`):**
```json
{
  "column_ids": [
    "col-1",
    "col-2",
    "col-4a5b-6c7d",
    "col-3"
  ]
}
```

**Responses & Status Codes:**
##### Status Code `200 OK`
```json
[
  {
    "id": "col-1",
    "status": "todo",
    "label": "TO DO",
    "order": 1,
    "is_custom": false
  },
  {
    "id": "col-2",
    "status": "in_progress",
    "label": "IN PROGRESS",
    "order": 2,
    "is_custom": false
  },
  {
    "id": "col-4a5b-6c7d",
    "status": "qa_review",
    "label": "Quality Assurance",
    "order": 3,
    "is_custom": true
  },
  {
    "id": "col-3",
    "status": "done",
    "label": "COMPLETED",
    "order": 4,
    "is_custom": false
  }
]
```

#### `DELETE` /task_management/api/v1/projects/{id}/columns/{column_id}
**Summary:** Delete Custom Column
**Description:** Delete a custom column. All tasks in this column are safely reassigned to backlog. Standard columns (todo, in_progress, done) cannot be deleted.

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string (UUID)` | Yes | Unique identifier of the project |
| `column_id` | `string` | Yes | Identifier of the custom column to delete |

**Responses & Status Codes:**
##### Status Code `200 OK`
```json
{
  "success": true,
  "message": "Column deleted successfully."
}
```

##### Status Code `400 Bad Request`
```json
{
  "status_code": 400,
  "success": false,
  "message": "Bad Request",
  "detail": "Standard system columns (todo, in_progress, done) cannot be deleted.",
  "error": {
    "code": "VALIDATION_ERROR"
  }
}
```

## 2.5 Tasks Router
**Purpose:** Task tracking, status transitions, attachments in S3, and restoration.
**Router Prefix URL:** `https://workstream-backend-1rr8.onrender.com/task_management/api/v1/tasks`

### `GET` /task_management/api/v1/tasks
**Summary:** List Tasks
**Description:** Retrieves tasks accessible to the current user with pagination and optional filtering by project, status, assignee, or priority.

**Headers:** `Authorization: Bearer <access_token>`

**Query Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `page` | `string` | No | Page number (1-based) |
| `pageSize` | `string` | No | Page size |
| `projectId` | `string` | No | Filter by project UUID |
| `status` | `string` | No | Filter by task status |
| `priority` | `string` | No | Filter by priority |
| `assigneeId` | `string` | No | Filter by assignee UUID |
| `dueDate` | `string` | No | Filter by due date (YYYY-MM-DD) |
| `tag` | `string` | No | Filter tasks by tag |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "items": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "projectId": "550e8400-e29b-41d4-a716-446655440000",
      "title": "string",
      "description": "string",
      "priority": "low",
      "status": "string",
      "assigneeId": "550e8400-e29b-41d4-a716-446655440000",
      "dueDate": "2026-11-30",
      "tags": [
        "string"
      ],
      "attachmentKey": "string",
      "attachmentName": "string",
      "isDeleted": false,
      "createdAt": "2026-11-30T10:00:00Z",
      "updatedAt": "2026-11-30T10:00:00Z"
    }
  ],
  "pagination": {
    "totalItems": 1,
    "page": 1,
    "pageSize": 1,
    "totalPages": 1,
    "hasNextPage": true,
    "hasPrevPage": true
  }
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `POST` /task_management/api/v1/tasks
**Summary:** Create Task
**Description:** Creates a task within a project, validates the assignee's project membership, and invalidates affected dashboard caches.

**Headers:** `Authorization: Bearer <access_token>`

**Request Body (`application/json`):**
```json
{
  "projectId": "550e8400-e29b-41d4-a716-446655440000",
  "title": "string",
  "description": "string",
  "priority": "low",
  "status": "todo",
  "assigneeId": "550e8400-e29b-41d4-a716-446655440000",
  "dueDate": "2026-11-30",
  "tags": [
    "string"
  ]
}
```

**Responses & Status Codes:**
#### Status Code `201` (Successful Response)
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "projectId": "550e8400-e29b-41d4-a716-446655440000",
  "title": "string",
  "description": "string",
  "priority": "low",
  "status": "string",
  "assigneeId": "550e8400-e29b-41d4-a716-446655440000",
  "dueDate": "2026-11-30",
  "tags": [
    "string"
  ],
  "attachmentKey": "string",
  "attachmentName": "string",
  "isDeleted": false,
  "createdAt": "2026-11-30T10:00:00Z",
  "updatedAt": "2026-11-30T10:00:00Z"
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `GET` /task_management/api/v1/tasks/{id}
**Summary:** Get Task Details
**Description:** Retrieves full task details by its UUID.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "projectId": "550e8400-e29b-41d4-a716-446655440000",
  "title": "string",
  "description": "string",
  "priority": "low",
  "status": "string",
  "assigneeId": "550e8400-e29b-41d4-a716-446655440000",
  "dueDate": "2026-11-30",
  "tags": [
    "string"
  ],
  "attachmentKey": "string",
  "attachmentName": "string",
  "isDeleted": false,
  "createdAt": "2026-11-30T10:00:00Z",
  "updatedAt": "2026-11-30T10:00:00Z"
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `PATCH` /task_management/api/v1/tasks/{id}
**Summary:** Update Task
**Description:** Partially updates task details. Changing status records a project activity and invalidates affected dashboard caches.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Request Body (`application/json`):**
```json
{
  "projectId": "550e8400-e29b-41d4-a716-446655440000",
  "title": "string",
  "description": "string",
  "priority": "low",
  "status": "string",
  "assigneeId": "550e8400-e29b-41d4-a716-446655440000",
  "dueDate": "2026-11-30",
  "tags": [
    "string"
  ]
}
```

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "projectId": "550e8400-e29b-41d4-a716-446655440000",
  "title": "string",
  "description": "string",
  "priority": "low",
  "status": "string",
  "assigneeId": "550e8400-e29b-41d4-a716-446655440000",
  "dueDate": "2026-11-30",
  "tags": [
    "string"
  ],
  "attachmentKey": "string",
  "attachmentName": "string",
  "isDeleted": false,
  "createdAt": "2026-11-30T10:00:00Z",
  "updatedAt": "2026-11-30T10:00:00Z"
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `DELETE` /task_management/api/v1/tasks/{id}
**Summary:** Delete Task
**Description:** Deletes a task and its related activity records. Restricted to Admin users.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "success": true,
  "message": "Task deleted successfully."
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `POST` /task_management/api/v1/tasks/{id}/restore
**Summary:** Restore Task
**Description:** Restores a soft-deleted task back to its active column on the Kanban board.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "projectId": "550e8400-e29b-41d4-a716-446655440000",
  "title": "string",
  "description": "string",
  "priority": "low",
  "status": "string",
  "assigneeId": "550e8400-e29b-41d4-a716-446655440000",
  "dueDate": "2026-11-30",
  "tags": [
    "string"
  ],
  "attachmentKey": "string",
  "attachmentName": "string",
  "isDeleted": false,
  "createdAt": "2026-11-30T10:00:00Z",
  "updatedAt": "2026-11-30T10:00:00Z"
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `POST` /task_management/api/v1/tasks/{id}/attachment
**Summary:** Upload Task Attachment to S3
**Description:** Uploads a task attachment to S3 and updates task metadata in PostgreSQL. Only workspace Admin or the assigned member can upload.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Request Body (`multipart/form-data`):**
```json
{
  "file": "<binary file upload (e.g. image/png, application/pdf)>"
}
```

**Responses & Status Codes:**
#### Status Code `201` (Successful Response)
*No content body returned.*

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `DELETE` /task_management/api/v1/tasks/{id}/attachment
**Summary:** Delete Task Attachment
**Description:** Deletes the attachment from S3 and clears the reference in PostgreSQL. Only workspace Admin or the assigned member can delete.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
*No content body returned.*

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `GET` /task_management/api/v1/tasks/{id}/attachment/download
**Summary:** Get Attachment Presigned Download URL
**Description:** Generates a temporary signed S3 URL allowing the user to download the attachment directly.

**Headers:** `Authorization: Bearer <access_token>`

**Path Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Target resource identifier |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
*No content body returned.*

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

## 2.6 Dashboard Router
**Purpose:** Role-tailored overview statistics and summary KPIs for Admins and Members.
**Router Prefix URL:** `https://workstream-backend-1rr8.onrender.com/task_management/api/v1/dashboard`

### `GET` /task_management/api/v1/dashboard/stats
**Summary:** Get Dashboard Statistics
**Description:** Retrieve role-tailored dashboard metrics and activities with Redis caching (TTL: 60s).

**Headers:** `Authorization: Bearer <access_token>`

**Responses & Status Codes:**
#### Status Code `200` (Dashboard statistics retrieved successfully.)
```json
{
  "totalProjects": 1,
  "totalTasks": 1,
  "completedTasks": 1,
  "overdueTasks": 1,
  "recentlyCreatedTasks": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "projectId": "550e8400-e29b-41d4-a716-446655440000",
      "title": "string",
      "description": "string",
      "priority": "low",
      "status": "string",
      "assigneeId": "550e8400-e29b-41d4-a716-446655440000",
      "dueDate": "2026-11-30",
      "tags": [
        "string"
      ],
      "attachmentKey": "string",
      "attachmentName": "string",
      "isDeleted": false,
      "createdAt": "2026-11-30T10:00:00Z",
      "updatedAt": "2026-11-30T10:00:00Z"
    }
  ],
  "recentActivity": [
    {
      "id": "string",
      "type": "string",
      "message": "string",
      "timestamp": "string"
    }
  ]
}
```

#### Status Code `401` (Unauthorized: missing or invalid authentication token.)
```json
{
  "status_code": 401,
  "success": false,
  "message": "Unauthorized",
  "detail": "Could not validate credentials",
  "error": {
    "code": "UNAUTHORIZED"
  }
}
```

## 2.7 Analytics Router
**Purpose:** Project velocity, status distribution, and completion rates.
**Router Prefix URL:** `https://workstream-backend-1rr8.onrender.com/task_management/api/v1/analytics`

### `GET` /task_management/api/v1/analytics/data
**Summary:** Get Analytics Data
**Description:** Retrieve task status distribution, assignee workloads, and completion trends for Recharts (TTL: 300s).

**Headers:** `Authorization: Bearer <access_token>`

**Query Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `projectId` | `string` | No | Optional project ID to filter analytics to a specific project. |

**Responses & Status Codes:**
#### Status Code `200` (Analytics dataset retrieved successfully.)
```json
{
  "statusDistribution": [
    {
      "name": "string",
      "value": 1,
      "color": "string"
    }
  ],
  "tasksByAssignee": [
    {
      "assignee": "string",
      "name": "string",
      "count": 1,
      "tasksCount": 1
    }
  ],
  "completionTrends": [
    {
      "date": "string",
      "completed": 1,
      "completedCount": 1
    }
  ]
}
```

#### Status Code `401` (Unauthorized: missing or invalid authentication token.)
```json
{
  "status_code": 401,
  "success": false,
  "message": "Unauthorized",
  "detail": "Could not validate credentials",
  "error": {
    "code": "UNAUTHORIZED"
  }
}
```

#### Status Code `403` (Forbidden: user does not have permission to access this project's analytics.)
```json
{
  "status_code": 403,
  "success": false,
  "message": "Forbidden",
  "detail": "Insufficient permissions. Admin role required.",
  "error": {
    "code": "FORBIDDEN"
  }
}
```

#### Status Code `404` (Not Found: specified project does not exist.)
```json
{
  "status_code": 404,
  "success": false,
  "message": "Resource not found",
  "detail": "Resource with specified identifier not found.",
  "error": {
    "code": "NOT_FOUND"
  }
}
```

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

## 2.8 HTMX Router
**Purpose:** Server-rendered interactive HTML fragments for dashboard widgets.
**Router Prefix URL:** `https://workstream-backend-1rr8.onrender.com/htmx`

### `GET` /htmx/dashboard
**Summary:** HTMX Dashboard Full Page
**Description:** Renders the full HTML dashboard page with HTMX polling script.


**Query Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `token` | `string` | No | Optional JWT token passed in query parameter |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
*No content body returned.*

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```

### `GET` /htmx/dashboard/stats
**Summary:** HTMX Dashboard Stats Fragment
**Description:** Returns the server-rendered HTML KPI fragment swapped into DOM by HTMX.


**Query Parameters:**
| Parameter | Type | Required | Description |
|---|---|---|---|
| `token` | `string` | No | Optional JWT token passed in query parameter |

**Responses & Status Codes:**
#### Status Code `200` (Successful Response)
*No content body returned.*

#### Status Code `422` (Validation Error)
```json
{
  "detail": [
    {
      "loc": [
        "string"
      ],
      "msg": "string",
      "type": "string",
      "input": {},
      "ctx": {}
    }
  ]
}
```
