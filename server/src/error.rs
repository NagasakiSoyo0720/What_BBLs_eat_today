use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{json, Value};

#[derive(Debug)]
pub struct FieldError {
    pub field: String,
    pub message: String,
}

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
    pub fields: Option<Vec<FieldError>>,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self { status, code, message: message.into(), fields: None }
    }
    pub fn validation(errors: Vec<sched_core::validate::ValidationError>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            code: "VALIDATION_ERROR",
            message: "validation failed".into(),
            fields: Some(
                errors.into_iter().map(|e| FieldError { field: e.field, message: e.message }).collect(),
            ),
        }
    }
    pub fn auth_required() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "AUTH_REQUIRED", "authentication required")
    }
    pub fn account_disabled() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "ACCOUNT_DISABLED", "account disabled")
    }
    pub fn permission_denied() -> Self {
        Self::new(StatusCode::FORBIDDEN, "PERMISSION_DENIED", "permission denied")
    }
    pub fn message_not_allowed() -> Self {
        Self::new(StatusCode::FORBIDDEN, "MESSAGE_NOT_ALLOWED", "message action not allowed")
    }
    pub fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "NOT_FOUND", "not found")
    }
    pub fn username_taken() -> Self {
        Self::new(StatusCode::CONFLICT, "USERNAME_TAKEN", "username already taken")
    }
    /// §4.1/§4.4：仅用于新用户名占坑或管理员新增用户且 6 人容量已满。
    pub fn user_limit_reached() -> Self {
        Self::new(
            StatusCode::CONFLICT,
            "USER_LIMIT_REACHED",
            "server user capacity reached (6 accounts)",
        )
    }
    pub fn version_conflict() -> Self {
        Self::new(StatusCode::CONFLICT, "SCHEDULE_VERSION_CONFLICT", "schedule version conflict, re-pull and replay")
    }
    pub fn schema_too_old() -> Self {
        Self::new(StatusCode::BAD_REQUEST, "SCHEMA_TOO_OLD", "client too old, get a new package from the group")
    }
    pub fn schema_too_new() -> Self {
        Self::new(StatusCode::BAD_REQUEST, "SCHEMA_TOO_NEW", "client too new, server needs upgrade")
    }
    pub fn internal() -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR", "internal error")
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = json!({ "code": self.code, "message": self.message });
        if let Some(fields) = self.fields {
            body["fields"] = Value::Array(
                fields.into_iter().map(|f| json!({ "field": f.field, "message": f.message })).collect(),
            );
        }
        (self.status, axum::Json(body)).into_response()
    }
}

/// ADR-MAIN-15：错误响应统一注入 requestId；不返回堆栈/路径/秘密。
pub async fn request_id_middleware(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let rid = uuid::Uuid::new_v4().to_string();
    let resp = next.run(req).await;
    if !resp.status().is_client_error() && !resp.status().is_server_error() {
        return resp;
    }
    let (mut parts, body) = resp.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, 256 * 1024).await else {
        return Response::from_parts(parts, axum::body::Body::empty());
    };
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(mut v) if v.get("code").is_some() => {
            v["requestId"] = json!(rid);
            parts.headers.remove(header::CONTENT_LENGTH);
            Response::from_parts(parts, axum::body::Body::from(serde_json::to_vec(&v).unwrap()))
        }
        _ => Response::from_parts(parts, axum::body::Body::from(bytes)),
    }
}