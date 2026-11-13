#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Tauri 2 窗口壳（spec §3.2/ADR-13）：薄壳，只做 command 桥接。
//! 前端一切服务器通信经这些 command 进入 Rust 内核（webview 不直接触网）。
//! 业务逻辑全部在 sched-client 内核模块与 core 纯函数中，壳内无业务规则。

use sched_client::config::Config;
use sched_client::host_api::HostApi;
use sched_client::plugin_loader::PluginRegistry;
use sched_client::state::KernelState;
use sched_platform::{Platform, WindowsPlatform};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{Manager, State};

struct AppState(Arc<KernelState>);

#[tauri::command]
fn data_query(state: State<AppState>, entity: String, filter: Value) -> Result<Vec<Value>, String> {
    HostApi::new(state.0.clone()).data_query(&entity, &filter)
}

#[tauri::command]
fn data_write(state: State<AppState>, method: String, path: String, body: Value) -> Result<Value, String> {
    HostApi::new(state.0.clone()).data_write(&method, &path, &body)
}

#[tauri::command]
fn data_store_set(state: State<AppState>, plugin_id: String, key: String, value: Value) -> Result<(), String> {
    HostApi::new(state.0.clone()).data_store_set(&plugin_id, &key, &value)
}

#[tauri::command]
fn data_store_get(state: State<AppState>, plugin_id: String, key: String) -> Result<Option<Value>, String> {
    HostApi::new(state.0.clone()).data_store_get(&plugin_id, &key)
}

#[tauri::command]
fn sync_status(state: State<AppState>) -> Value {
    HostApi::new(state.0.clone()).sync_status()
}

#[tauri::command]
fn session_login(state: State<AppState>, username: String, password: String) -> Result<Value, String> {
    state.0.session.lock().unwrap().login(&username, &password)
}

#[tauri::command]
fn session_logout(state: State<AppState>) -> Result<(), String> {
    state.0.session.lock().unwrap().logout()
}

#[tauri::command]
fn session_current(state: State<AppState>) -> Option<Value> {
    state.0.session.lock().unwrap().current_user().cloned()
}

#[tauri::command]
fn platform_capabilities(state: State<AppState>) -> Value {
    HostApi::new(state.0.clone()).platform_capabilities()
}

#[tauri::command]
fn algorithms_invoke(state: State<AppState>, name: String, input: Value) -> Result<Value, String> {
    HostApi::new(state.0.clone()).algorithms_invoke(&name, &input)
}

#[tauri::command]
fn plugin_list(state: State<AppState>) -> Result<Vec<Value>, String> {
    let reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    reg.list()
}

/// CR-01：返回启用中第三方插件的可执行代码；被拒项单独列出供界面提示。
#[tauri::command]
fn plugin_loadables(state: State<AppState>) -> Result<Value, String> {
    let reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    let (loadable, rejected) = reg.loadable()?;
    Ok(json!({ "loadable": loadable, "rejected": rejected }))
}

/// §4.6/§6.1：插件生命周期管理（启用/停用/删旧版本/卸载）。
#[tauri::command]
fn plugin_enable(state: State<AppState>, plugin_id: String, version: String) -> Result<(), String> {
    let mut reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    reg.enable(&plugin_id, &version)
}

#[tauri::command]
fn plugin_disable(state: State<AppState>, plugin_id: String, version: String) -> Result<(), String> {
    let mut reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    reg.disable(&plugin_id, &version)
}

#[tauri::command]
fn plugin_delete_version(
    state: State<AppState>,
    plugin_id: String,
    version: String,
) -> Result<(), String> {
    let mut reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    reg.delete_version(&plugin_id, &version)
}

#[tauri::command]
fn plugin_uninstall(state: State<AppState>, plugin_id: String) -> Result<(), String> {
    let mut reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    reg.uninstall(&plugin_id)
}

#[tauri::command]
fn data_get(state: State<AppState>, path: String) -> Result<Value, String> {
    let resp = state.0.session.lock().unwrap().get(&path)?;
    Ok(json!({ "status": resp.status, "body": resp.body }))
}

#[tauri::command]
fn config_get(state: State<AppState>) -> Value {
    json!({
        "serverUrl": state.0.config.server_url,
        "certFingerprint": state.0.config.cert_fingerprint,
        "dataDir": state.0.data_dir.to_string_lossy(),
    })
}

/// ADR-MAIN-35：配置变更落盘后重启生效；指纹变更须用户显式确认（ADR-13 TOFU）。
#[tauri::command]
fn config_set(
    state: State<AppState>,
    server_url: String,
    cert_fingerprint: String,
    fingerprint_confirmed: bool,
) -> Result<(), String> {
    let mut cfg = state.0.config.clone();
    if cert_fingerprint != cfg.cert_fingerprint && !fingerprint_confirmed {
        return Err("TOFU: fingerprint change requires explicit user confirmation (ADR-13)".into());
    }
    cfg.server_url = server_url;
    cfg.cert_fingerprint = cert_fingerprint;
    cfg.save(&state.0.data_dir)
}

#[tauri::command]
fn data_dir_migrate(state: State<AppState>, new_dir: String) -> Result<(), String> {
    sched_client::data_dir::migrate_data_dir(
        &state.0.data_dir,
        std::path::Path::new(&new_dir),
        &state.0.config,
    )?;
    Ok(())
}

#[tauri::command]
fn plugin_install_package(
    state: State<AppState>,
    filename: String,
    bytes: Vec<u8>,
) -> Result<Value, String> {
    let tmp = state
        .0
        .data_dir
        .join("cache")
        .join(format!("pkg-{}", uuid::Uuid::new_v4()));
    let mut reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    let result = sched_client::plugin_loader::install_package_zip(&mut reg, &filename, &bytes, &tmp);
    let _ = std::fs::remove_dir_all(&tmp);
    result
}

#[tauri::command]
fn app_restart(app: tauri::AppHandle) {
    tauri::process::restart(&app.env());
}

fn main() {
    let platform = WindowsPlatform;
    // §9.2 大文件夹布局：正式安装后数据目录默认与程序同根（root/data），
    // 程序在 root/app 时取 root；不可写则回退 platform 标准目录。
    #[cfg(not(debug_assertions))]
    let data_dir = {
        let mut dir = platform.default_data_dir();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(parent) = exe.parent() {
                let root = if parent.file_name().and_then(|s| s.to_str()) == Some("app") {
                    parent.parent().unwrap_or(parent)
                } else {
                    parent
                };
                let candidate = root.join("data");
                if std::fs::create_dir_all(&candidate).is_ok() {
                    dir = candidate;
                }
            }
        }
        dir
    };
    #[cfg(debug_assertions)]
    let data_dir = platform.default_data_dir();
    // 首启写默认配置（服务器地址/指纹由阶段四引导向导填写）；
    // 占位指纹保证内核可启动，未配置时不产生有效网络请求。
    if !Config::config_path(&data_dir).exists() {
        let _ = std::fs::create_dir_all(&data_dir);
        // 构建时注入的服务器地址与指纹；未注入时为空地址 + 占位指纹。
        let cfg = Config::first_boot_defaults();
        let _ = cfg.save(&data_dir);
    }
    let state = KernelState::boot(&data_dir, Box::new(WindowsPlatform)).expect("kernel boot");
    let _poll = state.spawn_polling();
    tauri::Builder::default()
        .manage(AppState(state))
        .setup(|app| {
            use tauri::Emitter;
            let handle = app.handle().clone();
            let state = app.state::<AppState>().0.clone();
            // §9.3：首启把安装包内置的源码快照与 devkit 释放到 data_dir；
            // 已存在的版本目录不覆盖。
            if let Ok(resources) = app.path().resource_dir() {
                match sched_client::first_run::release_bundled(&resources, &state.data_dir) {
                    Ok(list) if !list.is_empty() => {
                        tracing::info!(released = ?list, "released bundled source/devkit");
                    }
                    Ok(_) => {}
                    Err(e) => tracing::warn!(error = %e, "release bundled resources failed"),
                }
            }
            state.on_sync(Box::new(move |entities| {
                let _ = handle.emit("sync://changes", entities.to_vec());
            }));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            data_query,
            data_write,
            data_get,
            data_store_set,
            data_store_get,
            sync_status,
            session_login,
            session_logout,
            session_current,
            platform_capabilities,
            algorithms_invoke,
            plugin_list,
            plugin_loadables,
            plugin_enable,
            plugin_disable,
            plugin_delete_version,
            plugin_uninstall,
            config_get,
            config_set,
            data_dir_migrate,
            plugin_install_package,
            app_restart
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}