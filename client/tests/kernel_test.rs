mod common;

use common::*;
use sched_client::config::Config;
use sched_client::host_api::{validate_plugin_id, HostApi};
use sched_client::plugin_loader::{
    check_host_api, content_sha256, kernel_range_accepts, parse_filename, validate_manifest,
    PluginRegistry, HOST_API_GROUPS,
};
use sched_client::state::KernelState;
use sched_platform::WindowsPlatform;
use serde_json::{json, Value};
use std::sync::Arc;
use tempfile::TempDir;

fn boot_state(server: &TestServer) -> (Arc<KernelState>, TempDir) {
    let tmp = TempDir::new().unwrap();
    let config = Config {
        server_url: server.base_url.clone(),
        cert_fingerprint: server.fingerprint.clone(),
        paths: Default::default(),
    };
    config.save(tmp.path()).unwrap();
    let state = KernelState::boot(tmp.path(), Box::new(WindowsPlatform)).unwrap();
    (state, tmp)
}

fn login_admin(state: &KernelState) {
    state
        .session
        .lock()
        .unwrap()
        .login("admin", TEST_PASSWORD)
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn host_api_query_write_store_algorithms() {
    let server = start_server().await;
    let (state, _tmp) = boot_state(&server);
    login_admin(&state);
    let api = HostApi::new(state.clone());

    // 先同步一次，镜像里有 users
    {
        let cookie = state.session.lock().unwrap().cookie().unwrap().to_string();
        state.engine.lock().unwrap().poll_once(&cookie).unwrap();
    }
    let users = api.data_query("users", &json!({})).unwrap();
    assert!(users.iter().any(|u| u["username"] == json!("admin")));
    // filter 等值匹配
    let filtered = api.data_query("users", &json!({ "username": "admin" })).unwrap();
    assert_eq!(filtered.len(), 1);
    // 白名单外拒绝
    assert!(api.data_query("sessions", &json!({})).is_err());

    // data.write 自动幂等键：POST 建号
    let resp = api
        .data_write("POST", "/api/v1/admin/users", &json!({ "username": "赵同学", "display_name": "赵同学" }))
        .unwrap();
    assert_eq!(resp["status"], json!(200), "{resp}");

    // data.store：namespace 必须等于 pluginId
    api.data_store_set("compare-plus", "k1", &json!({ "a": 1 })).unwrap();
    assert_eq!(api.data_store_get("compare-plus", "k1").unwrap(), Some(json!({ "a": 1 })));
    assert!(api.data_store_set("Bad_Slug", "k", &json!(1)).is_err());
    assert!(api.data_store_set("../escape", "k", &json!(1)).is_err());

    // algorithms：注册/调用/缺失降级
    api.algorithms_register(
        "echo:v1",
        Arc::new(|input: &Value| Ok(input.clone())),
    );
    assert_eq!(api.algorithms_invoke("echo:v1", &json!({ "x": 1 })).unwrap(), json!({ "x": 1 }));
    assert!(api.algorithms_invoke("missing:v1", &json!({})).is_err());

    // capabilities 与 sync_status 形状
    let caps = api.platform_capabilities();
    assert_eq!(caps["canCustomDataDir"], json!(true));
    assert!(caps["hostApi"].as_array().unwrap().contains(&json!("data.query")));
    let st = api.sync_status();
    assert_eq!(st["status"], json!("Connected"));
    assert!(st["cursor"].as_i64().unwrap() > 0);
    assert_eq!(api.ui_states().as_array().unwrap().len(), 4);
    assert!(api.session_current().is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn polling_thread_notifies_on_sync_with_entities() {
    let server = start_server().await;
    let (state, _tmp) = boot_state(&server);
    login_admin(&state);

    let (tx, rx) = std::sync::mpsc::channel::<Vec<String>>();
    state.on_sync(Box::new(move |entities| {
        let _ = tx.send(entities.to_vec());
    }));
    let handle = state.spawn_polling();
    // 首轮立即轮询；users 变更应触发回调
    let entities = rx.recv_timeout(std::time::Duration::from_secs(10)).expect("onSync callback");
    assert!(entities.contains(&"users".to_string()), "{entities:?}");
    state.stop.store(true, std::sync::atomic::Ordering::Relaxed);
    handle.join().unwrap();
}

#[test]
fn manifest_validation_and_filename_rules() {
    assert_eq!(
        parse_filename("compare-plus-1.2.0.plugin.schedpkg").unwrap(),
        ("compare-plus".into(), "1.2.0".into(), "plugin".into())
    );
    assert!(parse_filename("compare-plus-1.2.plugin.schedpkg").is_err());
    assert!(parse_filename("Bad_Slug-1.2.0.plugin.schedpkg").is_err());
    assert!(parse_filename("compare-plus-1.2.0.plugin.zip").is_err());
    assert!(parse_filename("kernel-3.1.0.system.schedpkg").is_ok());

    assert!(kernel_range_accepts("3.0.0", "3.x"));
    assert!(kernel_range_accepts("3.0.0", "3.0.0"));
    assert!(!kernel_range_accepts("4.0.0", "3.x"));
    assert!(!kernel_range_accepts("3.0.0", "2.x"));
    assert!(!kernel_range_accepts("3.1.0", "3.0.x"));

    assert!(validate_plugin_id("compare-plus").is_ok());
    assert!(validate_plugin_id("system-onboarding").is_ok());
    assert!(validate_plugin_id("Bad").is_err());
    assert!(validate_plugin_id("").is_err());

    assert!(check_host_api(&["data.query".into()], HOST_API_GROUPS).is_ok());
    assert!(check_host_api(&["nope".into()], HOST_API_GROUPS).is_err());
}

#[test]
fn plugin_lifecycle_install_enable_switch_delete_uninstall() {
    let tmp = TempDir::new().unwrap();
    let config = Config {
        server_url: "https://127.0.0.1:1".into(),
        cert_fingerprint: "ab".repeat(32),
        paths: Default::default(),
    };
    config.save(tmp.path()).unwrap();
    sched_client::data_dir::ensure_layout(tmp.path(), &config).unwrap();

    // 构造插件源目录（manifest 之外的内容先落盘以计算 sha256）
    let src = tmp.path().join("src-pkg");
    std::fs::create_dir_all(src.join("dist")).unwrap();
    std::fs::write(src.join("dist/index.js"), "export default {};\n").unwrap();
    std::fs::write(src.join("README.md"), "# 比对增强\n用途：示例插件。\n").unwrap();
    let sha = content_sha256(&src).unwrap();
    let manifest = json!({
        "kind": "plugin", "pluginId": "compare-plus", "name": "比对增强", "version": "1.0.0",
        "author": "陈同学", "description": "示例", "devGuideVersion": "DEV-GUIDE-3.0",
        "pluginGuideVersion": "PLUGIN-GUIDE-3.0", "minKernelVersion": "3.0.0", "maxKernelVersion": "3.x",
        "entry": "dist/index.js", "sha256": sha, "changelog": "首版",
        "requiresHostApi": ["data.query"], "provides": { "algorithms": ["compare-plus:v1"] }
    });
    std::fs::write(src.join("manifest.json"), manifest.to_string()).unwrap();

    // 校验：sha 一致通过；篡改拒绝；错误 devGuideVersion 拒绝
    let m = validate_manifest(&manifest, &content_sha256(&src).unwrap()).unwrap();
    assert_eq!(m.id, "compare-plus");
    assert!(validate_manifest(&manifest, &"cd".repeat(32)).is_err());
    let mut bad = manifest.clone();
    bad["devGuideVersion"] = json!("DEV-GUIDE-2.0");
    assert!(validate_manifest(&bad, &sha).is_err());
    let mut bad2 = manifest.clone();
    bad2["minKernelVersion"] = json!("4.0.0");
    assert!(validate_manifest(&bad2, &sha).is_err());

    let mut reg = PluginRegistry::open(tmp.path(), &config).unwrap();
    reg.install(&src, &m).unwrap();
    // 同 (id, version) 不可覆盖（§7.3）
    assert!(reg.install(&src, &m).is_err());
    reg.enable("compare-plus", "1.0.0").unwrap();

    // 第二版本并存与切换
    let mut m2 = m.clone();
    m2.version = "1.1.0".into();
    let src2 = tmp.path().join("src-pkg2");
    std::fs::create_dir_all(&src2).unwrap();
    std::fs::write(src2.join("index.js"), "// v1.1\n").unwrap();
    let sha2 = content_sha256(&src2).unwrap();
    let mut manifest2 = manifest.clone();
    manifest2["version"] = json!("1.1.0");
    manifest2["sha256"] = json!(sha2);
    std::fs::write(src2.join("manifest.json"), manifest2.to_string()).unwrap();
    let m2 = validate_manifest(&manifest2, &sha2).unwrap();
    reg.install(&src2, &m2).unwrap();
    reg.enable("compare-plus", "1.1.0").unwrap();
    let list = reg.list().unwrap();
    let enabled: Vec<&Value> = list.iter().filter(|r| r["status"] == json!("enabled")).collect();
    assert_eq!(enabled.len(), 1);
    assert_eq!(enabled[0]["version"], json!("1.1.0"));

    // 启用版本不可删；旧版本可删
    assert!(reg.delete_version("compare-plus", "1.1.0").is_err());
    reg.delete_version("compare-plus", "1.0.0").unwrap();

    // 卸载：先禁用再清理，记录保留
    reg.uninstall("compare-plus").unwrap();
    assert!(!tmp.path().join("plugins/compare-plus").exists());
    let list = reg.list().unwrap();
    assert!(list.iter().all(|r| r["status"] == json!("uninstalled")));
    assert!(list.iter().all(|r| r["uninstalledAt"].is_string()));
}