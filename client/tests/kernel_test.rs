mod common;

use common::*;
use sched_client::config::Config;
use sched_client::host_api::{validate_plugin_id, HostApi};
use sched_client::plugin_loader::{
    check_host_api, content_sha256, install_package_zip, kernel_range_accepts, parse_filename,
    resolve_entry, validate_manifest, validate_package_layout, PluginRegistry, HOST_API_GROUPS,
    MAX_ENTRY_BYTES,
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

    // 区间判定以当前内核为准，避免版本升级后夹具写死旧版本。
    let kernel = sched_core::version::KERNEL_VERSION;
    let major = kernel.split('.').next().unwrap();
    assert!(kernel_range_accepts(kernel, &format!("{major}.x")));
    assert!(kernel_range_accepts(kernel, kernel));
    assert!(!kernel_range_accepts("99.0.0", &format!("{major}.x")));
    assert!(!kernel_range_accepts(kernel, "0.x"));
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
        "author": "陈同学", "description": "示例", "devGuideVersion": "DEV-GUIDE-3.2",
        "pluginGuideVersion": "PLUGIN-GUIDE-3.2", "minKernelVersion": "3.0.0", "maxKernelVersion": "3.x",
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
    std::fs::create_dir_all(src2.join("dist")).unwrap();
    std::fs::write(src2.join("dist/index.js"), "// v1.1\n").unwrap();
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
        "description": "测试包", "devGuideVersion": "DEV-GUIDE-3.2",
        "pluginGuideVersion": "PLUGIN-GUIDE-3.2", "minKernelVersion": "3.0.0",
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
        "author": "system", "devGuideVersion": "DEV-GUIDE-3.2",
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

/// 构造第三方插件源目录（manifest 之外的字节先落盘，再算 sha256）。
fn make_third_party_src(
    root: &std::path::Path,
    id: &str,
    version: &str,
    entry: &str,
    files: &[(&str, &str)],
) -> sched_client::plugin_loader::Manifest {
    std::fs::create_dir_all(root).unwrap();
    for (rel, body) in files {
        let p = root.join(rel);
        if let Some(parent) = p.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(p, body).unwrap();
    }
    let sha = content_sha256(root).unwrap();
    let manifest = json!({
        "kind": "plugin", "pluginId": id, "name": id, "version": version,
        "author": "测试作者", "description": "集成测试", "devGuideVersion": "DEV-GUIDE-3.2",
        "pluginGuideVersion": "PLUGIN-GUIDE-3.2", "minKernelVersion": "3.0.0",
        "maxKernelVersion": "3.x", "entry": entry, "sha256": sha,
        "requiresHostApi": ["data.query"], "provides": {}
    });
    std::fs::write(root.join("manifest.json"), manifest.to_string()).unwrap();
    validate_manifest(&manifest, &sha).unwrap()
}

fn test_config() -> Config {
    Config {
        server_url: "https://127.0.0.1:1".into(),
        cert_fingerprint: "ab".repeat(32),
        paths: Default::default(),
    }
}

#[test]
fn loadable_returns_enabled_third_party_plugin_code() {
    let tmp = TempDir::new().unwrap();
    let config = test_config();
    config.save(tmp.path()).unwrap();
    sched_client::data_dir::ensure_layout(tmp.path(), &config).unwrap();

    let src = tmp.path().join("pkg");
    let m = make_third_party_src(
        &src,
        "demo-plugin",
        "1.0.0",
        "dist/index.js",
        &[("dist/index.js", "export function register(ctx) { ctx.registerNav({label:'演示',path:'/plugins/demo-plugin'}); }\n")],
    );
    let mut reg = PluginRegistry::open(tmp.path(), &config).unwrap();
    reg.install(&src, &m).unwrap();

    // 已安装但未启用：不加载
    let (ok, rejected) = reg.loadable().unwrap();
    assert!(ok.is_empty(), "{ok:?}");
    assert!(rejected.is_empty(), "未启用不应算加载失败：{rejected:?}");

    reg.enable("demo-plugin", "1.0.0").unwrap();
    let (ok, rejected) = reg.loadable().unwrap();
    assert!(rejected.is_empty(), "{rejected:?}");
    assert_eq!(ok.len(), 1, "内置插件不得进入动态加载列表：{ok:?}");
    assert_eq!(ok[0]["pluginId"], json!("demo-plugin"));
    assert_eq!(ok[0]["version"], json!("1.0.0"));
    assert_eq!(ok[0]["entry"], json!("dist/index.js"));
    assert!(ok[0]["code"].as_str().unwrap().contains("registerNav"));

    // 禁用后模块消失（切换/卸载同理）
    reg.disable("demo-plugin", "1.0.0").unwrap();
    let (ok, _) = reg.loadable().unwrap();
    assert!(ok.is_empty());
}

#[test]
fn loadable_rejects_tampered_missing_oversized_and_non_js_entries() {
    let tmp = TempDir::new().unwrap();
    let config = test_config();
    config.save(tmp.path()).unwrap();
    sched_client::data_dir::ensure_layout(tmp.path(), &config).unwrap();
    let mut reg = PluginRegistry::open(tmp.path(), &config).unwrap();

    // 安装后篡改内容 → 哈希不符
    let tampered_src = tmp.path().join("tampered");
    let m = make_third_party_src(
        &tampered_src,
        "tampered",
        "1.0.0",
        "dist/index.js",
        &[("dist/index.js", "export default {};\n")],
    );
    reg.install(&tampered_src, &m).unwrap();
    reg.enable("tampered", "1.0.0").unwrap();
    std::fs::write(
        tmp.path().join("plugins/tampered/1.0.0/dist/extra.js"),
        "// injected\n",
    )
    .unwrap();
    let (ok, rejected) = reg.loadable().unwrap();
    assert!(!ok.iter().any(|v| v["pluginId"] == json!("tampered")));
    let why = rejected.iter().find(|v| v["pluginId"] == json!("tampered")).unwrap();
    assert!(why["error"].as_str().unwrap().contains("SHA-256"), "{why}");

    // 安装后入口文件被删 → 缺失
    let missing_src = tmp.path().join("missing");
    let m = make_third_party_src(
        &missing_src,
        "missing-entry",
        "1.0.0",
        "dist/index.js",
        &[("dist/index.js", "export default {};\n")],
    );
    reg.install(&missing_src, &m).unwrap();
    reg.enable("missing-entry", "1.0.0").unwrap();
    std::fs::remove_file(tmp.path().join("plugins/missing-entry/1.0.0/dist/index.js")).unwrap();
    let (_, rejected) = reg.loadable().unwrap();
    let why = rejected
        .iter()
        .find(|v| v["pluginId"] == json!("missing-entry"))
        .unwrap();
    assert!(why["error"].as_str().unwrap().contains("SHA-256"), "先被哈希拦下：{why}");

    // 入口超 4 MiB → 拒绝（安装期不限制字节数，加载期限制）
    let big_src = tmp.path().join("big");
    let big = "a".repeat((MAX_ENTRY_BYTES + 1) as usize);
    let m = make_third_party_src(
        &big_src,
        "big-entry",
        "1.0.0",
        "dist/index.js",
        &[("dist/index.js", &big)],
    );
    reg.install(&big_src, &m).unwrap();
    reg.enable("big-entry", "1.0.0").unwrap();
    let (_, rejected) = reg.loadable().unwrap();
    let why = rejected.iter().find(|v| v["pluginId"] == json!("big-entry")).unwrap();
    assert!(why["error"].as_str().unwrap().contains("too large"), "{why}");

    // 入口不是 .js/.mjs → 拒绝
    let ts_src = tmp.path().join("ts");
    let m = make_third_party_src(
        &ts_src,
        "ts-entry",
        "1.0.0",
        "src/index.ts",
        &[("src/index.ts", "export default {};\n")],
    );
    reg.install(&ts_src, &m).unwrap();
    reg.enable("ts-entry", "1.0.0").unwrap();
    let (_, rejected) = reg.loadable().unwrap();
    let why = rejected.iter().find(|v| v["pluginId"] == json!("ts-entry")).unwrap();
    assert!(why["error"].as_str().unwrap().contains(".js"), "{why}");
}

#[test]
fn install_rejects_entry_outside_package_or_absent() {
    let tmp = TempDir::new().unwrap();
    let config = test_config();
    config.save(tmp.path()).unwrap();
    sched_client::data_dir::ensure_layout(tmp.path(), &config).unwrap();
    let mut reg = PluginRegistry::open(tmp.path(), &config).unwrap();

    // ../ 越界
    let escape_src = tmp.path().join("escape");
    let m = make_third_party_src(
        &escape_src,
        "escape",
        "1.0.0",
        "../outside.js",
        &[("index.js", "export default {};\n")],
    );
    let err = reg.install(&escape_src, &m).unwrap_err();
    assert!(err.contains("escapes"), "{err}");
    assert!(!tmp.path().join("plugins/escape").exists());

    // 绝对路径
    let abs_src = tmp.path().join("abs");
    let m = make_third_party_src(
        &abs_src,
        "abs-entry",
        "1.0.0",
        "C:/Windows/System32/evil.js",
        &[("index.js", "export default {};\n")],
    );
    let err = reg.install(&abs_src, &m).unwrap_err();
    assert!(err.contains("relative") || err.contains("escapes"), "{err}");

    // 入口不存在
    let absent_src = tmp.path().join("absent");
    let m = make_third_party_src(
        &absent_src,
        "absent",
        "1.0.0",
        "dist/none.js",
        &[("dist/index.js", "export default {};\n")],
    );
    let err = reg.install(&absent_src, &m).unwrap_err();
    assert!(err.contains("not found"), "{err}");

    // manifest 未声明 entry
    let no_entry_src = tmp.path().join("no-entry");
    std::fs::create_dir_all(no_entry_src.join("dist")).unwrap();
    std::fs::write(no_entry_src.join("dist/index.js"), "export default {};\n").unwrap();
    let sha = content_sha256(&no_entry_src).unwrap();
    let manifest = json!({
        "kind": "plugin", "pluginId": "no-entry", "name": "n", "version": "1.0.0",
        "author": "a", "devGuideVersion": "DEV-GUIDE-3.2",
        "pluginGuideVersion": "PLUGIN-GUIDE-3.2", "minKernelVersion": "3.0.0",
        "maxKernelVersion": "3.x", "sha256": sha
    });
    std::fs::write(no_entry_src.join("manifest.json"), manifest.to_string()).unwrap();
    let m = validate_manifest(&manifest, &sha).unwrap();
    let err = reg.install(&no_entry_src, &m).unwrap_err();
    assert!(err.contains("entry"), "{err}");

    // resolve_entry 对合法入口返回包内路径
    let ok = resolve_entry(&no_entry_src, "dist/index.js").unwrap();
    assert!(ok.ends_with("dist/index.js") || ok.ends_with("dist\\index.js"), "{ok:?}");
}

#[test]
fn install_rolls_back_directory_when_db_record_fails() {
    // CR-07：DB 登记失败后目录必须回滚，且可立即重装。
    let tmp = TempDir::new().unwrap();
    let config = test_config();
    config.save(tmp.path()).unwrap();
    sched_client::data_dir::ensure_layout(tmp.path(), &config).unwrap();
    let mut reg = PluginRegistry::open(tmp.path(), &config).unwrap();

    let src = tmp.path().join("rollback");
    let m = make_third_party_src(
        &src,
        "rollback",
        "1.0.0",
        "dist/index.js",
        &[("dist/index.js", "export default {};\n")],
    );

    // 用第二条连接预置同 (plugin_id, version) 记录，制造 UNIQUE 冲突。
    let db_path = tmp.path().join("data").join("local.db");
    let raw = rusqlite::Connection::open(&db_path).unwrap();
    let blocker = uuid::Uuid::new_v4().to_string();
    raw.execute(
        "INSERT INTO plugin_records (id, plugin_id, version, author, dev_guide_version, status, installed_at)
         VALUES (?1, 'rollback', '1.0.0', 'x', 'DEV-GUIDE-3.2', 'installed', '2026-01-01T00:00:00Z')",
        rusqlite::params![blocker],
    )
    .unwrap();

    let err = reg.install(&src, &m).unwrap_err();
    assert!(err.contains("record failed"), "{err}");
    assert!(
        !tmp.path().join("plugins/rollback/1.0.0").exists(),
        "DB 失败后不得留下未登记目录"
    );

    // 清除冲突后可立即重装（证明没有残留目录阻塞）
    raw.execute("DELETE FROM plugin_records WHERE id = ?1", rusqlite::params![blocker])
        .unwrap();
    reg.install(&src, &m).unwrap();
    assert!(tmp.path().join("plugins/rollback/1.0.0/dist/index.js").exists());
}

#[test]
fn builtin_upgrade_registers_new_version_without_reviving_disabled() {
    // CR-11：按 (pluginId, version) 登记；启用中的旧版由新版接管，主动禁用不擅自恢复。
    let tmp = TempDir::new().unwrap();
    let config = test_config();
    config.save(tmp.path()).unwrap();
    sched_client::data_dir::ensure_layout(tmp.path(), &config).unwrap();

    let db_path = tmp.path().join("data").join("local.db");
    let _ = PluginRegistry::open(tmp.path(), &config).unwrap();
    {
        let raw = rusqlite::Connection::open(&db_path).unwrap();
        raw.execute("DELETE FROM plugin_records WHERE plugin_id = 'compare'", []).unwrap();
        raw.execute(
            "INSERT INTO plugin_records (id, plugin_id, version, author, dev_guide_version, status, installed_at)
             VALUES (?1, 'compare', '0.0.9', 'system', 'DEV-GUIDE-3.2', 'enabled', '2026-01-01T00:00:00Z')",
            rusqlite::params![uuid::Uuid::new_v4().to_string()],
        )
        .unwrap();
    }
    let reg = PluginRegistry::open(tmp.path(), &config).unwrap();
    let rows: Vec<Value> = reg
        .list()
        .unwrap()
        .into_iter()
        .filter(|r| r["pluginId"] == json!("compare"))
        .collect();
    assert_eq!(rows.len(), 2, "旧版保留、新版补登：{rows:?}");
    let old = rows.iter().find(|r| r["version"] == json!("0.0.9")).unwrap();
    let new = rows.iter().find(|r| r["version"] == json!("1.0.0")).unwrap();
    assert_eq!(new["status"], json!("enabled"), "启用中的旧版由新版接管");
    assert_eq!(old["status"], json!("disabled"));

    // 用户主动禁用（无 enabled 记录）→ 新版本只登记为 installed
    {
        let raw = rusqlite::Connection::open(&db_path).unwrap();
        raw.execute("DELETE FROM plugin_records WHERE plugin_id = 'compare'", []).unwrap();
        raw.execute(
            "INSERT INTO plugin_records (id, plugin_id, version, author, dev_guide_version, status, installed_at)
             VALUES (?1, 'compare', '0.0.9', 'system', 'DEV-GUIDE-3.2', 'disabled', '2026-01-01T00:00:00Z')",
            rusqlite::params![uuid::Uuid::new_v4().to_string()],
        )
        .unwrap();
    }
    let reg = PluginRegistry::open(tmp.path(), &config).unwrap();
    let row = reg
        .list()
        .unwrap()
        .into_iter()
        .find(|r| r["pluginId"] == json!("compare") && r["version"] == json!("1.0.0"))
        .unwrap();
    assert_eq!(row["status"], json!("installed"), "不擅自恢复用户禁用");
}

#[test]
fn plugin_store_concurrent_writes_do_not_lose_keys_and_corruption_is_reported() {
    // CR-12：每插件互斥 + 原子 rename；损坏 JSON 备份后报错，不静默当空。
    let tmp = TempDir::new().unwrap();
    let config = test_config();
    config.save(tmp.path()).unwrap();
    sched_client::data_dir::ensure_layout(tmp.path(), &config).unwrap();
    let state = KernelState::boot(tmp.path(), Box::new(WindowsPlatform)).unwrap();
    let api = Arc::new(HostApi::new(state));

    let mut handles = Vec::new();
    for writer in 0..8 {
        let api = api.clone();
        handles.push(std::thread::spawn(move || {
            for round in 0..10 {
                let key = format!("k-{writer}-{round}");
                api.data_store_set("kv-plugin", &key, &json!(round)).unwrap();
            }
        }));
    }
    for handle in handles {
        handle.join().unwrap();
    }
    for writer in 0..8 {
        for round in 0..10 {
            let key = format!("k-{writer}-{round}");
            assert_eq!(
                api.data_store_get("kv-plugin", &key).unwrap(),
                Some(json!(round)),
                "并发写在 {key} 上互相覆盖了"
            );
        }
    }

    // C-2：私有存储按用户名分区；未登录时落在 _anonymous 分区。
    let dir = tmp
        .path()
        .join("plugin-data")
        .join("kv-plugin")
        .join("users")
        .join("_anonymous");
    let store = dir.join("store.json");
    std::fs::write(&store, "{not valid json").unwrap();
    let err = api.data_store_get("kv-plugin", "k-0-0").unwrap_err();
    assert!(err.contains("corrupt"), "{err}");
    let backed_up = std::fs::read_dir(&dir).unwrap().any(|e| {
        e.ok()
            .map(|e| {
                let n = e.file_name().to_string_lossy().into_owned();
                n.contains("corrupt-")
            })
            .unwrap_or(false)
    });
    assert!(backed_up, "损坏文件必须先备份再报错");

    // 原子写不遗留临时文件
    let leftovers = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().starts_with("store.json.tmp-"))
        .count();
    assert_eq!(leftovers, 0);
}

#[test]
fn zip_resource_limits_are_enforced() {
    // CR-08：条目数、单文件、压缩比、总解压量都要在写盘前拒绝。
    fn zip_entries(files: &[(String, Vec<u8>)]) -> Vec<u8> {
        use std::io::Write;
        let mut cursor = std::io::Cursor::new(Vec::new());
        {
            let mut zw = zip::ZipWriter::new(&mut cursor);
            let opts = zip::write::SimpleFileOptions::default();
                // 默认 deflate：压缩比测试才有意义。
            for (name, data) in files {
                zw.start_file(name.as_str(), opts).unwrap();
                zw.write_all(data).unwrap();
            }
            zw.finish().unwrap();
        }
        cursor.into_inner()
    }

    let tmp = TempDir::new().unwrap();
    let config = test_config();
    config.save(tmp.path()).unwrap();
    sched_client::data_dir::ensure_layout(tmp.path(), &config).unwrap();
    let mut reg = PluginRegistry::open(tmp.path(), &config).unwrap();

    // 1 万条以上
    let many: Vec<(String, Vec<u8>)> = (0..10_001)
        .map(|i| (format!("f{i}.txt"), Vec::new()))
        .collect();
    let err = install_package_zip(
        &mut reg,
        "limits-1.0.0.plugin.schedpkg",
        &zip_entries(&many),
        &tmp.path().join("cache/limits1"),
    )
    .unwrap_err();
    assert!(err.contains("entries"), "{err}");

    // 单文件超 16 MiB（先命中单文件上限）
    let big = vec![0u8; (16 * 1024 * 1024 + 1) as usize];
    let err = install_package_zip(
        &mut reg,
        "limits-1.0.0.plugin.schedpkg",
        &zip_entries(&[("big.bin".into(), big)]),
        &tmp.path().join("cache/limits2"),
    )
    .unwrap_err();
    assert!(err.contains("too large"), "{err}");

    // 压缩比过高（1 MiB 全零）
    let zeros = vec![0u8; 1024 * 1024];
    let err = install_package_zip(
        &mut reg,
        "limits-1.0.0.plugin.schedpkg",
        &zip_entries(&[("zeros.bin".into(), zeros)]),
        &tmp.path().join("cache/limits3"),
    )
    .unwrap_err();
    assert!(err.contains("ratio"), "{err}");

    // 总解压量超 64 MiB（5 × 13 MiB 不可压数据）
    let mut seed = 0x1234_5678u64;
    let mut chunk = vec![0u8; 13 * 1024 * 1024];
    for b in chunk.iter_mut() {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        *b = (seed >> 33) as u8;
    }
    let total: Vec<(String, Vec<u8>)> = (0..5).map(|i| (format!("rand{i}.bin"), chunk.clone())).collect();
    let err = install_package_zip(
        &mut reg,
        "limits-1.0.0.plugin.schedpkg",
        &zip_entries(&total),
        &tmp.path().join("cache/limits4"),
    )
    .unwrap_err();
    assert!(err.contains("uncompressed size"), "{err}");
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

#[test]
fn plugin_manager_entry_cannot_be_disabled() {
    let tmp = TempDir::new().unwrap();
    let config = Config {
        server_url: "https://127.0.0.1:1".into(),
        cert_fingerprint: "ab".repeat(32),
        paths: Default::default(),
    };
    config.save(tmp.path()).unwrap();
    sched_client::data_dir::ensure_layout(tmp.path(), &config).unwrap();

    let mut reg = PluginRegistry::open(tmp.path(), &config).unwrap();
    let err = reg.disable("onboarding-admin", "3.0.0").unwrap_err();
    assert!(err.contains("plugin manager"), "{err}");

    // 状态保持 enabled，重启后 UI 仍可进入插件管理
    let list = reg.list().unwrap();
    let admin: Vec<&Value> = list
        .iter()
        .filter(|r| r["pluginId"] == json!("onboarding-admin"))
        .collect();
    assert_eq!(admin.len(), 1);
    assert_eq!(admin[0]["status"], json!("enabled"));
}

// ---------------------------------------------------------------------------
// C-2：插件私有存储按用户名分区 + 旧版共用文件迁移
// ---------------------------------------------------------------------------

#[test]
fn plugin_store_is_partitioned_per_user_and_legacy_file_is_migrated() {
    let tmp = TempDir::new().unwrap();
    let config = test_config();
    config.save(tmp.path()).unwrap();
    sched_client::data_dir::ensure_layout(tmp.path(), &config).unwrap();

    let plugin_dir = tmp.path().join("plugin-data").join("onboarding-admin");
    std::fs::create_dir_all(&plugin_dir).unwrap();
    // 旧版共用文件：内容里带着上一个账号的 username。
    std::fs::write(
        plugin_dir.join("store.json"),
        r#"{"wizard":{"step":"done","server":{"username":"alice"}}}"#,
    )
    .unwrap();

    let state = KernelState::boot(tmp.path(), Box::new(WindowsPlatform)).unwrap();
    let api = HostApi::new(state);
    // 未登录时读的是空分区，不应看到 alice 的向导进度。
    assert_eq!(api.data_store_get("onboarding-admin", "wizard").unwrap(), None);

    // 迁移结果：alice 的分区拿到旧数据，原文件改名备份而非删除。
    let migrated = plugin_dir
        .join("users")
        .join("alice")
        .join("store.json");
    assert!(migrated.exists(), "旧数据应迁到内容声明的账号分区");
    assert!(plugin_dir.join("store.legacy.bak").exists(), "原文件必须保留备份");
    let text = std::fs::read_to_string(&migrated).unwrap();
    assert!(text.contains("done"));
}

#[test]
fn partition_names_cannot_escape_the_plugin_directory() {
    assert_eq!(sched_client::host_api::partition_of("admin"), "admin");
    assert_eq!(sched_client::host_api::partition_of(""), "_anonymous");
    assert_eq!(sched_client::host_api::partition_of("  "), "_anonymous");
    assert_eq!(sched_client::host_api::partition_of(".."), "_legacy-..");
    // 中文/斜杠一律编码，不会产生路径分隔符。
    let encoded = sched_client::host_api::partition_of("张三/../x");
    assert!(!encoded.contains('/') && !encoded.contains('\\'));
}
