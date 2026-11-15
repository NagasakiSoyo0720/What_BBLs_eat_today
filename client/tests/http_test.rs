mod common;

use common::*;
use sched_client::http::{HttpError, PinnedClient};
use serde_json::json;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pinned_client_hello_login_and_me() {
    let server = start_server().await;
    let client = PinnedClient::new(&server.base_url, &server.fingerprint).unwrap();

    let resp = client.get("/api/v1/hello", None).unwrap();
    assert_eq!(resp.status, 200);
    assert_eq!(resp.body["serverVersion"], json!("3.2.0"));
    assert_eq!(resp.body["schemaMin"], json!(1));

    let resp = client
        .post("/api/v1/auth/login", None, &json!({ "username": "admin", "password": TEST_PASSWORD }), None)
        .unwrap();
    assert_eq!(resp.status, 200, "{:?}", resp.body);
    let cookie = resp.set_cookie.expect("login must set session cookie");
    let token = cookie.split(';').next().unwrap().trim_start_matches("session=");

    let resp = client.get("/api/v1/users/me", Some(token)).unwrap();
    assert_eq!(resp.status, 200);
    assert_eq!(resp.body["username"], json!("admin"));
    assert!(resp.body.get("password_hash").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn wrong_fingerprint_rejected() {
    let server = start_server().await;
    let bad = "ab".repeat(32);
    let client = PinnedClient::new(&server.base_url, &bad).unwrap();
    let err = client.get("/api/v1/hello", None).unwrap_err();
    assert!(matches!(err, HttpError::Tls(_)), "expected Tls rejection, got {err:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dev_guide_public_over_pinned_tls() {
    let server = start_server().await;
    let client = PinnedClient::new(&server.base_url, &server.fingerprint).unwrap();
    let resp = client.get("/api/dev-guide", None).unwrap();
    assert_eq!(resp.status, 200);
    assert_eq!(resp.body["devGuideVersion"], json!("DEV-GUIDE-3.2"));
    assert_eq!(resp.body["pluginGuideVersion"], json!("PLUGIN-GUIDE-3.2"));
}