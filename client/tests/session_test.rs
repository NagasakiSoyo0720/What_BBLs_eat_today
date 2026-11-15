//! Phase 3 unit C 验收：会话管理（§4.1 登录/会话、§5.4 幂等写、§5.7 409 上抛、
//! ADR-13 TOFU 确认门控）。真实 sched-server over 钉扎 TLS。
mod common;

use common::*;
use sched_client::session::SessionManager;
use serde_json::json;

fn new_mgr(server: &TestServer) -> SessionManager {
    SessionManager::new(&server.base_url, &server.fingerprint).unwrap()
}

fn user_count(mgr: &SessionManager) -> usize {
    let resp = mgr.read("/api/v1/users").unwrap();
    assert_eq!(resp.status, 200);
    resp.body.as_array().expect("users list").len()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn login_caches_user_and_cookie() {
    let server = start_server().await;
    let mut mgr = new_mgr(&server);
    assert!(!mgr.is_logged_in());
    assert!(mgr.current_user().is_none());
    assert!(mgr.cookie().is_none());

    let body = mgr.login("admin", TEST_PASSWORD).unwrap();
    assert_eq!(body["user"]["username"], json!("admin"));
    assert!(mgr.is_logged_in());
    assert!(mgr.cookie().unwrap().len() >= 16, "token looks like a session cookie value");
    assert_eq!(mgr.current_user().unwrap()["username"], json!("admin"));
    assert!(mgr.current_user().unwrap().get("password_hash").is_none());

    // 会话令牌直接可用于在线读（§4.1 本地模式经 command 层管理 cookie）。
    let me = mgr.read("/api/v1/users/me").unwrap();
    assert_eq!(me.status, 200);
    assert_eq!(me.body["username"], json!("admin"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn login_unified_auth_required_and_claim() {
    let server = start_server().await;
    seed_user(&server, "carol");

    // 已存在 + 密码错误：统一 401，不暴露用户名是否存在（ADR-10）。
    let mut wrong_pw = new_mgr(&server);
    let err = wrong_pw.login("carol", "not-the-password").unwrap_err();
    assert!(err.contains("401") && err.contains("AUTH_REQUIRED"), "{err}");
    assert!(!wrong_pw.is_logged_in());

    // 不存在 + 密码错误：同一 code，且不建号。
    let mut ghost_wrong = new_mgr(&server);
    let err = ghost_wrong.login("ghost", "not-the-password").unwrap_err();
    assert!(err.contains("AUTH_REQUIRED"), "{err}");
    assert!(!ghost_wrong.is_logged_in());

    // 不存在 + 固定密码：登录即占坑（SPEC-3.2 §4.1 LoginOrClaim）。
    let mut claim = new_mgr(&server);
    let body = claim.login("ghost", TEST_PASSWORD).unwrap();
    assert_eq!(body["user"]["username"], json!("ghost"));
    assert_eq!(body["user"]["role"], json!("user"));
    assert!(claim.is_logged_in());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn wrong_fingerprint_login_rejected() {
    let server = start_server().await;
    let mut mgr =
        SessionManager::new(&server.base_url, &"cd".repeat(32)).unwrap();
    let err = mgr.login("admin", TEST_PASSWORD).unwrap_err();
    assert!(err.contains("tls"), "expected TLS rejection, got {err}");
    assert!(!mgr.is_logged_in());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_write_require_login() {
    let server = start_server().await;
    let mgr = new_mgr(&server);
    assert!(mgr.read("/api/v1/users").is_err());
    assert!(mgr.write("/api/v1/admin/users", &json!({"username": "x"})).is_err());
    assert!(mgr
        .write_with_key("/api/v1/admin/users", &json!({"username": "x"}), "k")
        .is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn logout_clears_session_state() {
    let server = start_server().await;
    let mut mgr = new_mgr(&server);
    mgr.login("admin", TEST_PASSWORD).unwrap();
    mgr.logout().unwrap();
    assert!(!mgr.is_logged_in());
    assert!(mgr.cookie().is_none());
    assert!(mgr.current_user().is_none());
    assert!(mgr.read("/api/v1/users").is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn write_auto_idempotency_key_creates_distinct_users() {
    let server = start_server().await;
    let mut mgr = new_mgr(&server);
    mgr.login("admin", TEST_PASSWORD).unwrap();
    let base = user_count(&mgr);

    // §5.4：两次 write → 两个不同的自动 Idempotency-Key → 建两个用户。
    let r1 = mgr
        .write("/api/v1/admin/users", &json!({ "username": "auto-one" }))
        .unwrap();
    assert_eq!(r1.status, 200, "{:?}", r1.body);
    let r2 = mgr
        .write("/api/v1/admin/users", &json!({ "username": "auto-two" }))
        .unwrap();
    assert_eq!(r2.status, 200, "{:?}", r2.body);
    assert_ne!(r1.body["id"], r2.body["id"]);
    assert_eq!(user_count(&mgr), base + 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn write_with_key_replay_returns_first_result() {
    let server = start_server().await;
    let mut mgr = new_mgr(&server);
    mgr.login("admin", TEST_PASSWORD).unwrap();
    let base = user_count(&mgr);

    let key = uuid::Uuid::new_v4().to_string();
    let body = json!({ "username": "replayed-user" });
    let first = mgr.write_with_key("/api/v1/admin/users", &body, &key).unwrap();
    assert_eq!(first.status, 200, "{:?}", first.body);
    // §5.4 去重：同 (user_id, key) 重复请求返回首次结果，不再建号。
    let replay = mgr.write_with_key("/api/v1/admin/users", &body, &key).unwrap();
    assert_eq!(replay.status, 200);
    assert_eq!(replay.body, first.body);
    assert_eq!(user_count(&mgr), base + 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn conflict_409_surfaces_as_ok() {
    let server = start_server().await;
    let mut mgr = new_mgr(&server);
    mgr.login("admin", TEST_PASSWORD).unwrap();
    let base = user_count(&mgr);

    let body = json!({ "username": "dup-name" });
    let ok = mgr.write("/api/v1/admin/users", &body).unwrap();
    assert_eq!(ok.status, 200);
    // §5.7：新键重写同名 → 409 以 Ok 上抛，由调用方决策（课表 expectedBaseVersion
    // 冲突路径同构：write 返回 Ok(status=409, code=SCHEDULE_VERSION_CONFLICT)）。
    let conflict = mgr.write("/api/v1/admin/users", &body).unwrap();
    assert_eq!(conflict.status, 409);
    assert_eq!(conflict.body["code"], json!("USERNAME_TAKEN"));
    assert_eq!(user_count(&mgr), base + 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tofu_update_fingerprint_gate() {
    let server = start_server().await;
    let mut mgr = new_mgr(&server);
    mgr.login("admin", TEST_PASSWORD).unwrap();
    assert_eq!(mgr.fingerprint(), server.fingerprint);

    // ADR-13：未确认 → 拒绝，钉扎与会话不动。
    let err = mgr
        .update_fingerprint(&"ab".repeat(32), false)
        .unwrap_err();
    assert!(err.contains("TOFU"), "{err}");
    assert_eq!(mgr.fingerprint(), server.fingerprint);

    // 确认 → 重建 PinnedClient；已登录 cookie/user 保留，通道立即可用。
    mgr.update_fingerprint(&server.fingerprint, true).unwrap();
    assert!(mgr.is_logged_in());
    assert_eq!(mgr.current_user().unwrap()["username"], json!("admin"));
    let me = mgr.read("/api/v1/users/me").unwrap();
    assert_eq!(me.status, 200);

    // 确认更新到错误指纹后传输层被拒（证明客户端真的重建了）。
    mgr.update_fingerprint(&"ef".repeat(32), true).unwrap();
    assert_eq!(mgr.fingerprint(), "ef".repeat(32));
    let err = mgr.read("/api/v1/users/me").unwrap_err();
    assert!(err.contains("tls"), "{err}");
    // 会话态仍保留（重放正确指纹即可恢复）。
    assert!(mgr.is_logged_in());
    mgr.update_fingerprint(&server.fingerprint, true).unwrap();
    assert_eq!(mgr.read("/api/v1/users/me").unwrap().status, 200);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn invalid_fingerprint_hex_rejected_at_construction() {
    let err = SessionManager::new("https://127.0.0.1:1", "nothex").unwrap_err();
    assert!(err.contains("fingerprint"), "{err}");
}
