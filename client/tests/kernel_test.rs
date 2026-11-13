mod common;

use common::*;
use sched_client::config::Config;
use sched_client::host_api::{validate_plugin_id, HostApi};
use sched_client::plugin_loader::{
    check_host_api, content_sha256, install_package_zip, kernel_range_accepts, parse_filename,
    validate_manifest, validate_package_layout, PluginRegistry, HOST_API_GROUPS,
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
    let enabled: Vec<&Value> = list
        .iter()
        .filter(|r| r["pluginId"] == json!("compare-plus") && r["status"] == json!("enabled"))
        .collect();
    assert_eq!(enabled.len(), 1);
    assert_eq!(enabled[0]["version"], json!("1.1.0"));

    // 启用版本不可删；旧版本可删
    assert!(reg.delete_version("compare-plus", "1.1.0").is_err());
    reg.delete_version("compare-plus", "1.0.0").unwrap();

    // 卸载：先禁用再清理，记录保留
    reg.uninstall("compare-plus").unwrap();
    assert!(!tmp.path().join("plugins/compare-plus").exists());
    let list = reg.list().unwrap();
    let mine: Vec<&Value> = list.iter().filter(|r| r["pluginId"] == json!("compare-plus")).collect();
    assert!(mine.iter().all(|r| r["status"] == json!("uninstalled")));
    assert!(mine.iter().all(|r| r["uninstalledAt"].is_string()));
}
// ---------------------------------------------------------------------------
// 阶段五：.schedpkg 包内容与 system 包校验
// ---------------------------------------------------------------------------

fn write_plugin_layout(root: &std::path::Path, id: &str) {
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::create_dir_all(root.join("docs")).unwrap();
    std::fs::write(root.join("README.md"), format!("# {id}\n用途：测试包。\n")).unwrap();
    std::fs::write(root.join("LICENSE"), "MIT\n").unwrap();
    std::fs::write(root.join("docs/开发改造规范.md"), "dev\n").unwrap();
    std::fs::write(root.join("docs/插件开发规范.md"), "plugin\n").unwrap();
    std::fs::write(root.join("src/index.ts"), "export {};\n").unwrap();
}

fn plugin_manifest(id: &str, version: &str, sha: &str) -> Value {
    json!({
        "kind": "plugin", "pluginId": id, "name": id, "version": version, "author": "system",
        "description": "测试包", "devGuideVersion": "DEV-GUIDE-3.0",
        "pluginGuideVersion": "PLUGIN-GUIDE-3.0", "minKernelVersion": "3.0.0",
        "maxKernelVersion": "3.x", "entry": "src/index.ts", "sha256": sha,
        "requiresHostApi": ["data.query"], "provides": {}
    })
}

fn zip_dir(dir: &std::path::Path) -> Vec<u8> {
    use std::io::Write;
    fn collect(dir: &std::path::Path, base: &std::path::Path, out: &mut Vec<(String, std::path::PathBuf)>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let p = entry.unwrap().path();
            if p.is_dir() {
                collect(&p, base, out);
            } else {
                out.push((p.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/"), p));
            }
        }
    }
    let mut files = Vec::new();
    collect(dir, dir, &mut files);
    files.sort();
    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut zw = zip::ZipWriter::new(&mut cursor);
        for (rel, abs) in files {
            zw.start_file(rel, zip::write::SimpleFileOptions::default()).unwrap();
            zw.write_all(&std::fs::read(abs).unwrap()).unwrap();
        }
        zw.finish().unwrap();
    }
    cursor.into_inner()
}

#[test]
fn package_layout_requires_mandatory_files() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path();
    std::fs::create_dir_all(root.join("src")).unwrap();
    assert!(validate_package_layout(root, "plugin").is_err(), "缺 README");
    std::fs::write(root.join("README.md"), "# pkg\n").unwrap();
    assert!(validate_package_layout(root, "plugin").is_err(), "缺 LICENSE");
    std::fs::write(root.join("LICENSE"), "MIT\n").unwrap();
    assert!(validate_package_layout(root, "plugin").is_err(), "缺规范副本");
    std::fs::create_dir_all(root.join("docs")).unwrap();
    std::fs::write(root.join("docs/开发改造规范.md"), "dev\n").unwrap();
    assert!(validate_package_layout(root, "plugin").is_err(), "插件缺插件规范副本");
    std::fs::write(root.join("docs/插件开发规范.md"), "plugin\n").unwrap();
    assert!(validate_package_layout(root, "plugin").is_ok());
    // system 包要求前端与插件源码
    assert!(validate_package_layout(root, "system").is_err());
    std::fs::create_dir_all(root.join("frontend/src")).unwrap();
    assert!(validate_package_layout(root, "system").is_err());
    std::fs::create_dir_all(root.join("plugins/builtin")).unwrap();
    assert!(validate_package_layout(root, "system").is_ok());
}

#[test]
fn system_manifest_requires_proposal_fields() {
    let sha = "ab".repeat(32);
    let mut v = json!({
        "kind": "system", "packageId": "kernel", "name": "课表比对系统", "version": "3.0.0",
        "author": "system", "devGuideVersion": "DEV-GUIDE-3.0",
        "minKernelVersion": "3.0.0", "maxKernelVersion": "3.x", "sha256": sha
    });
    assert!(validate_manifest(&v, &sha).is_err(), "system 缺 proposal");
    v["proposal"] = json!({ "title": "t", "reason": "r", "migration": "none", "rollback": "r" });
    let m = validate_manifest(&v, &sha).unwrap();
    assert_eq!(m.kind, "system");
    assert_eq!(m.id, "kernel");
}

#[test]
fn install_package_zip_checks_layout_sha_and_rejects_system() {
    let tmp = TempDir::new().unwrap();
    let data = tmp.path();
    let config = Config {
        server_url: "https://127.0.0.1:1".into(),
        cert_fingerprint: "ab".repeat(32),
        paths: Default::default(),
    };
    config.save(data).unwrap();
    sched_client::data_dir::ensure_layout(data, &config).unwrap();

    let src = data.join("pkg-src");
    write_plugin_layout(&src, "layout-check");
    let sha = content_sha256(&src).unwrap();
    let manifest = plugin_manifest("layout-check", "1.0.0", &sha);
    std::fs::write(src.join("manifest.json"), manifest.to_string()).unwrap();

    let mut reg = PluginRegistry::open(data, &config).unwrap();
    let bytes = zip_dir(&src);
    let out = install_package_zip(
        &mut reg,
        "layout-check-1.0.0.plugin.schedpkg",
        &bytes,
        &data.join("cache/unzip"),
    )
    .unwrap();
    assert_eq!(out["pluginId"], json!("layout-check"));

    // 目录缺 README → 拒绝（在 sha 校验之前先拦）
    let bad = data.join("pkg-bad");
    write_plugin_layout(&bad, "bad-pkg");
    std::fs::remove_file(bad.join("README.md")).unwrap();
    let bad_manifest = plugin_manifest("bad-pkg", "1.0.0", &"cd".repeat(32));
    std::fs::write(bad.join("manifest.json"), bad_manifest.to_string()).unwrap();
    let err = install_package_zip(
        &mut reg,
        "bad-pkg-1.0.0.plugin.schedpkg",
        &zip_dir(&bad),
        &data.join("cache/unzip2"),
    )
    .unwrap_err();
    assert!(err.contains("README.md"), "{err}");

    // system 包不走插件安装器（§7.5）
    let err = install_package_zip(
        &mut reg,
        "kernel-3.0.0.system.schedpkg",
        &[],
        &data.join("cache/unzip3"),
    )
    .unwrap_err();
    assert!(err.contains("system"), "{err}");
}

#[test]
fn builtin_plugins_seeded_once_and_user_state_preserved() {
    let tmp = TempDir::new().unwrap();
    let config = Config {
        server_url: "https://127.0.0.1:1".into(),
        cert_fingerprint: "ab".repeat(32),
        paths: Default::default(),
    };
    config.save(tmp.path()).unwrap();
    sched_client::data_dir::ensure_layout(tmp.path(), &config).unwrap();

    let reg = PluginRegistry::open(tmp.path(), &config).unwrap();
    let list = reg.list().unwrap();
    let builtins: Vec<&Value> = list.iter().filter(|r| r["author"] == json!("system")).collect();
    assert_eq!(builtins.len(), 5, "five builtins seeded");
    assert!(builtins.iter().all(|r| r["status"] == json!("enabled")));
    drop(reg);

    // 用户禁用后再次打开：不重复插入、不把状态改回 enabled
    let mut reg = PluginRegistry::open(tmp.path(), &config).unwrap();
    reg.disable("compare", "1.0.0").unwrap();
    drop(reg);
    let reg = PluginRegistry::open(tmp.path(), &config).unwrap();
    let list = reg.list().unwrap();
    let compare: Vec<&Value> = list.iter().filter(|r| r["pluginId"] == json!("compare")).collect();
    assert_eq!(compare.len(), 1);
    assert_eq!(compare[0]["status"], json!("disabled"));
}
