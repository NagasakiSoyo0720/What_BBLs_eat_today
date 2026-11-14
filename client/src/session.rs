//! SPEC-3.0 §4.1 会话 + §5.4 写入 + ADR-13 TOFU / ADR-10 同权（phase 3 unit C）。
//!
//! 会话：登录获得随机令牌（服务器只存哈希），本模块经 [`PinnedClient`] 的
//! `set_cookie` 提取令牌并在后续请求携带——本地模式不经 webview Cookie 机制（§4.1）。
//! 写操作：§5.4 自动附 Idempotency-Key（UUID v4，每次调用新键）；显式键经
//! [`SessionManager::write_with_key`] 用于 §5.7 冲突（409）后的重放。
//! ADR-13 TOFU：指纹更新必须由用户显式确认（`user_confirmed` 门控），禁止静默换钉。
//! ADR-10：Agent 与用户同权——本接口对 Agent 无任何特殊分支，同一 login/write 通道。
//!
//! HTTP 状态码（含 4xx/409）以 [`crate::http::ApiResponse`] 原样上抛，由调用方决定
//! 重拉/重放；仅传输与 TLS 层失败映射为 `Err(String)`。

use crate::http::{ApiResponse, HttpError, PinnedClient};
use serde_json::Value;

/// 从 Set-Cookie 原值中提取 session 令牌。
/// 形如 `session=<token>; HttpOnly; Path=/`；无匹配返回 None。
fn extract_session_token(set_cookie: &str) -> Option<&str> {
    let first = set_cookie.split(';').next()?;
    let (name, value) = first.split_once('=')?;
    if name.trim() == "session" && !value.is_empty() {
        Some(value)
    } else {
        None
    }
}

/// 把非 2xx 响应体中的服务器 code/message 组装成错误串（ADR-10：登录失败统一
/// AUTH_REQUIRED 由服务器保证，本层原样携带、不自行分类）。
fn server_error(resp: &ApiResponse) -> String {
    let code = resp
        .body
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or("UNKNOWN");
    let message = resp
        .body
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("");
    format!("http {}: {} {}", resp.status, code, message)
}

fn transport_error(err: HttpError) -> String {
    match err {
        HttpError::Tls(m) => format!("tls: {m}"),
        HttpError::Transport(m) => format!("transport: {m}"),
    }
}

pub struct SessionManager {
    client: PinnedClient,
    base_url: String,
    cookie: Option<String>,
    user: Option<Value>,
}

// PinnedClient 未实现 Debug（http.rs 禁改），此处手写脱敏视图：不暴露令牌原值。
impl std::fmt::Debug for SessionManager {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SessionManager")
            .field("base_url", &self.base_url)
            .field("fingerprint", &self.client.fingerprint())
            .field("logged_in", &self.cookie.is_some())
            .field("user", &self.user)
            .finish()
    }
}

impl SessionManager {
    /// 以指纹钉扎客户端接入服务器（ADR-13）。指纹非法（非 32 字节 hex）→ Err。
    pub fn new(base_url: &str, fingerprint: &str) -> Result<Self, String> {
        let client = PinnedClient::new(base_url, fingerprint).map_err(transport_error)?;
        Ok(Self {
            client,
            base_url: base_url.to_string(),
            cookie: None,
            user: None,
        })
    }

    /// POST /api/v1/auth/login。200 → 存令牌、缓存 user 并返回响应体；
    /// 非 200 → Err（携带服务器 code/message，§4.1 统一 AUTH_REQUIRED 语义由服务器保证）；
    /// 传输/TLS 失败（含指纹不符，§11.5）→ Err。
    pub fn login(&mut self, username: &str, password: &str) -> Result<Value, String> {
        let body = serde_json::json!({ "username": username, "password": password });
        let resp = self
            .client
            .post("/api/v1/auth/login", None, &body, None)
            .map_err(transport_error)?;
        if resp.status != 200 {
            return Err(server_error(&resp));
        }
        let token = resp
            .set_cookie
            .as_deref()
            .and_then(extract_session_token)
            .ok_or_else(|| "login succeeded but no session cookie returned".to_string())?
            .to_string();
        self.cookie = Some(token);
        self.user = Some(
            resp.body
                .get("user")
                .cloned()
                .unwrap_or(Value::Object(Default::default())),
        );
        Ok(resp.body)
    }

    /// POST /api/v1/auth/logout（带 cookie）。200 → 清本地 cookie+user；
    /// 非 200/传输失败 → Err 且保留本地态（spec 未定义，见未尽事项）。
    pub fn logout(&mut self) -> Result<(), String> {
        let cookie = self
            .cookie
            .clone()
            .ok_or_else(|| "AUTH_REQUIRED: not logged in".to_string())?;
        let resp = self
            .client
            .post("/api/v1/auth/logout", Some(&cookie), &Value::Null, None)
            .map_err(transport_error)?;
        // ADR-MAIN-29：收到任何 HTTP 响应即清本地态（401=会话已被服务器吊销，
        // 继续显示已登录会误导）；仅传输错误保留本地态（无法确认服务器结果）。
        self.cookie = None;
        self.user = None;
        if resp.status != 200 {
            return Err(server_error(&resp));
        }
        Ok(())
    }

    /// 登录后缓存的用户公开信息（§4.1：user 对象，不含 password_hash）。
    pub fn current_user(&self) -> Option<&Value> {
        self.user.as_ref()
    }

    /// 是否持有会话令牌。
    pub fn is_logged_in(&self) -> bool {
        self.cookie.is_some()
    }

    /// 当前会话令牌（供 host_api/Tauri command 层透传；未登录为 None）。
    pub fn cookie(&self) -> Option<&str> {
        self.cookie.as_deref()
    }

    /// 在线读（GET）。未登录 → Err。HTTP 状态原样上抛。
    pub fn read(&self, path: &str) -> Result<ApiResponse, String> {
        let cookie = self
            .cookie
            .as_deref()
            .ok_or_else(|| "AUTH_REQUIRED: not logged in".to_string())?;
        self.client
            .get(path, Some(cookie))
            .map_err(transport_error)
    }

    /// §5.4 在线写（POST）：自动附 Idempotency-Key = UUID v4（每次调用新键，
    /// 服务器按 (user_id, key) 去重）。未登录 → Err。
    /// 409（乐观锁/用户名冲突，§5.7）等以 `Ok(ApiResponse)` 上抛，由调用方决定
    /// 重拉后经 [`write_with_key`] 重放；仅传输/TLS 错误 → Err。
    pub fn write(&self, path: &str, body: &Value) -> Result<ApiResponse, String> {
        let key = uuid::Uuid::new_v4().to_string();
        self.post(path, body, &key)
    }

    /// §5.7 冲突重放：以显式 Idempotency-Key 重写同一请求（重复请求返回首次结果）。
    pub fn write_with_key(&self, path: &str, body: &Value, key: &str) -> Result<ApiResponse, String> {
        if key.trim().is_empty() {
            return Err("Idempotency-Key must not be empty".to_string());
        }
        self.post(path, body, key)
    }

    fn post(&self, path: &str, body: &Value, key: &str) -> Result<ApiResponse, String> {
        let cookie = self
            .cookie
            .as_deref()
            .ok_or_else(|| "AUTH_REQUIRED: not logged in".to_string())?;
        self.client
            .post(path, Some(cookie), body, Some(key))
            .map_err(transport_error)
    }

    /// 只读 GET 通道（登录记录等非同步数据，§4.5）。
    pub fn get(&self, path: &str) -> Result<ApiResponse, String> {
        let cookie = self
            .cookie
            .as_deref()
            .ok_or_else(|| "AUTH_REQUIRED: not logged in".to_string())?;
        self.client.get(path, Some(cookie)).map_err(transport_error)
    }

    /// PUT 写通道（感想 upsert 等），自动幂等键（§5.4）。
    pub fn put(&self, path: &str, body: &Value) -> Result<ApiResponse, String> {
        let key = uuid::Uuid::new_v4().to_string();
        let cookie = self
            .cookie
            .as_deref()
            .ok_or_else(|| "AUTH_REQUIRED: not logged in".to_string())?;
        self.client
            .put(path, Some(cookie), body, Some(&key))
            .map_err(transport_error)
    }

    /// PATCH 写通道（资料/课表草稿编辑等），自动幂等键（§5.4）。
    pub fn patch(&self, path: &str, body: &Value) -> Result<ApiResponse, String> {
        let key = uuid::Uuid::new_v4().to_string();
        let cookie = self
            .cookie
            .as_deref()
            .ok_or_else(|| "AUTH_REQUIRED: not logged in".to_string())?;
        self.client
            .patch(path, Some(cookie), body, Some(&key))
            .map_err(transport_error)
    }

    /// DELETE 写通道（感想/留言软删等），自动幂等键（§5.4）。
    pub fn delete(&self, path: &str) -> Result<ApiResponse, String> {
        let key = uuid::Uuid::new_v4().to_string();
        let cookie = self
            .cookie
            .as_deref()
            .ok_or_else(|| "AUTH_REQUIRED: not logged in".to_string())?;
        self.client
            .delete(path, Some(cookie), Some(&key))
            .map_err(transport_error)
    }

    /// ADR-13 TOFU 手动确认更新：`user_confirmed == false` → 拒绝（禁止静默更新）；
    /// true → 用新指纹重建 [`PinnedClient`]，已登录会话的 cookie/user 保留
    /// （私钥轮换只换证书，令牌有效性由服务器会话决定）。
    pub fn update_fingerprint(&mut self, new_fingerprint: &str, user_confirmed: bool) -> Result<(), String> {
        if !user_confirmed {
            return Err(
                "TOFU: fingerprint update requires explicit user confirmation (ADR-13)".to_string(),
            );
        }
        self.client = PinnedClient::new(&self.base_url, new_fingerprint).map_err(transport_error)?;
        Ok(())
    }

    /// 当前钉扎的服务器证书指纹（hex）。
    pub fn fingerprint(&self) -> &str {
        self.client.fingerprint()
    }

    /// A-2：运行时切换到新的服务器地址/指纹（配置保存成功后调用）。
    /// 已持有令牌则保留——令牌有效性由服务器判定，重启之外不该迫使重新登录。
    pub fn rebind(&mut self, base_url: &str, fingerprint: &str) -> Result<(), String> {
        let client = PinnedClient::new(base_url, fingerprint).map_err(transport_error)?;
        self.client = client;
        self.base_url = base_url.trim_end_matches('/').to_string();
        Ok(())
    }

    /// C-5：把已持久化的令牌装回会话（启动静默恢复登录态用）。
    /// 不校验有效期——由调用方随后用 `read("/api/v1/users/me")` 判定。
    pub fn adopt_token(&mut self, token: &str, user: Value) {
        self.cookie = Some(token.to_string());
        self.user = Some(user);
    }

    /// 清空本地会话（令牌失效/用户退出时用）。
    pub fn clear(&mut self) {
        self.cookie = None;
        self.user = None;
    }
}
