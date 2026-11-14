#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Tauri 2 窗口壳（spec §3.2/ADR-13）：薄壳，只做 command 桥接。
//! 前端一切服务器通信经这些 command 进入 Rust 内核（webview 不直接触网）。
//! 业务逻辑全部在 sched-client 内核模块与 core 纯函数中，壳内无业务规则。
//!
//! **约定：所有 command 一律 `#[tauri::command(async)]`。**
//! Tauri 的同步命令在**主线程**上执行（见 tauri-macros 文档："Runs the command on the async
//! runtime instead of blocking the main thread"），而这些 command 里有网络请求、SQLite、
//! 遍历下载目录、启动浏览器等阻塞操作。只要有一个变慢，整个窗口就没反应——
//! 实测「用内置浏览器打开教务」被 Edge 合并那次，同步执行会冻结界面 **16 秒**。
//! 新增 command 请照此写 async；确实需要主线程的（例如碰 UI 句柄）再单独说明理由。

use sched_client::config::Config;
use sched_client::host_api::HostApi;
use sched_client::plugin_loader::PluginRegistry;
use sched_client::state::KernelState;
use sched_platform::{Platform, WindowsPlatform};
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{Manager, State};

struct AppState(Arc<KernelState>);

#[tauri::command(async)]
fn data_query(state: State<AppState>, entity: String, filter: Value) -> Result<Vec<Value>, String> {
    HostApi::new(state.0.clone()).data_query(&entity, &filter)
}

#[tauri::command(async)]
fn data_write(state: State<AppState>, method: String, path: String, body: Value) -> Result<Value, String> {
    HostApi::new(state.0.clone()).data_write(&method, &path, &body)
}

#[tauri::command(async)]
fn data_store_set(state: State<AppState>, plugin_id: String, key: String, value: Value) -> Result<(), String> {
    HostApi::new(state.0.clone()).data_store_set(&plugin_id, &key, &value)
}

#[tauri::command(async)]
fn data_store_get(state: State<AppState>, plugin_id: String, key: String) -> Result<Option<Value>, String> {
    HostApi::new(state.0.clone()).data_store_get(&plugin_id, &key)
}

#[tauri::command(async)]
fn sync_status(state: State<AppState>) -> Value {
    HostApi::new(state.0.clone()).sync_status()
}

#[tauri::command(async)]
fn session_login(state: State<AppState>, username: String, password: String) -> Result<Value, String> {
    let value = state.0.session.lock().unwrap().login(&username, &password)?;
    // C-5：登录成功即落一份 DPAPI 加密会话，重启免登录。
    // 失败不阻塞登录（只失去免登录能力），必须静默降级。
    let snapshot = {
        let session = state.0.session.lock().unwrap();
        session
            .cookie()
            .map(|c| c.to_string())
            .zip(session.current_user().cloned())
    };
    if let Some((token, user)) = snapshot {
        let path = state.0.data_dir.join("session.bin");
        if let Err(e) = sched_client::persist::save(&path, &token, &user) {
            tracing::warn!(error = %e, "session persistence unavailable; login still succeeded");
        }
    }
    Ok(value)
}

#[tauri::command(async)]
fn session_logout(state: State<AppState>) -> Result<(), String> {
    let result = state.0.session.lock().unwrap().logout();
    // C-5：无论服务器是否应答都清掉本机会话文件（用户点了退出就必须退出）。
    let _ = sched_client::persist::clear(&state.0.data_dir.join("session.bin"));
    result
}

#[tauri::command(async)]
fn session_current(state: State<AppState>) -> Option<Value> {
    state.0.session.lock().unwrap().current_user().cloned()
}

#[tauri::command(async)]
fn platform_capabilities(state: State<AppState>) -> Value {
    HostApi::new(state.0.clone()).platform_capabilities()
}

#[tauri::command(async)]
fn algorithms_invoke(state: State<AppState>, name: String, input: Value) -> Result<Value, String> {
    HostApi::new(state.0.clone()).algorithms_invoke(&name, &input)
}

// ---------------------------------------------------------------------------
// 课表文件回收：程序打开教务入口 → 用户导出 → 程序捡回最近的文件
//
// 为什么不做「程序代登录教务」：账密一旦进本程序就违背 ADR-10 的诚实威胁模型，
// 而且各校教务（正方/强智/URP）登录方式与动态校验不同，写死一套必然失效。
// 下面的命令让链路闭环而不碰凭据：浏览器负责登录，程序负责找回文件。
// ---------------------------------------------------------------------------

/// 内置浏览器当前使用的调试端口（进程内共享）。
static EDU_PORT: std::sync::OnceLock<std::sync::Mutex<Option<u16>>> = std::sync::OnceLock::new();

fn edu_port() -> &'static std::sync::Mutex<Option<u16>> {
    EDU_PORT.get_or_init(|| std::sync::Mutex::new(None))
}

fn valid_http_url(url: &str) -> Result<&str, String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        Ok(trimmed)
    } else {
        Err("只允许打开 http/https 地址".to_string())
    }
}

/// 调试端口的落盘标记（插件私有目录内）。
fn edu_port_marker(state: &AppState) -> std::path::PathBuf {
    state
        .0
        .data_dir
        .join("plugin-data")
        .join("course-import")
        .join("browser-port.txt")
}

/// 找回正在运行的实例端口：先看落盘标记（一次探测），再扫端口段（短超时）。
fn resolve_live_port(state: &AppState) -> Option<u16> {
    let marker = edu_port_marker(state);
    if let Some(port) = sched_client::edu_browser::read_port_marker(&marker) {
        if sched_client::edu_browser::cdp_alive(port) {
            return Some(port);
        }
    }
    let found = sched_client::edu_browser::live_port()?;
    sched_client::edu_browser::write_port_marker(&marker, found);
    Some(found)
}

/// 启动一个独立的浏览器实例（Edge/Chrome）并打开教务入口，返回调试端口。
///
/// 与「用系统浏览器打开」的区别：这个实例带调试端口，程序可以只读它当前页面的表格，
/// 从而实现"程序自己去教务把课表拿回来"。账号密码仍由用户在这个窗口里输入。
///
/// `(async)`：这个命令要等浏览器冷启动（0.7–3 秒，异常时到 8 秒）。
/// Tauri 的同步命令跑在主线程上，边等边把整个界面卡住——点了「打开」窗口就不动了。
#[tauri::command(async)]
fn edu_browser_open(state: State<AppState>, url: String) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let target = valid_http_url(&url)?;
    // 已经有活着的实例就直接复用：再 spawn 一个只会被 Edge 合并进现有进程，
    // 新端口绑不上，最后以"端口没响应"收场。
    let existing_port = {
        let guard = edu_port().lock().map_err(|e| e.to_string())?;
        *guard
    };
    if let Some(port) = existing_port {
        if sched_client::edu_browser::list_targets(port).is_ok() {
            // 复用时把窗口提到前台，否则用户看不到任何变化，会以为"点了没反应"。
            let _ = sched_client::edu_browser::bring_to_front(port);
            return Ok(json!({
                "port": port,
                "reused": true,
                "elapsedMs": started.elapsed().as_millis() as u64,
            }));
        }
    }
    // 内存里的端口在程序重启后就没了，但浏览器窗口和登录态还在。
    // 先查落盘标记（一次探测），再扫端口段（短超时），把在跑的实例捡回来。
    let probe_started = std::time::Instant::now();
    if let Some(port) = resolve_live_port(&state) {
        if let Ok(mut guard) = edu_port().lock() {
            *guard = Some(port);
        }
        let _ = sched_client::edu_browser::bring_to_front(port);
        return Ok(json!({
            "port": port,
            "reused": true,
            "probeMs": probe_started.elapsed().as_millis() as u64,
            "launchMs": 0,
            "elapsedMs": started.elapsed().as_millis() as u64,
        }));
    }
    let probe_ms = probe_started.elapsed().as_millis() as u64;
    let browser = sched_client::edu_browser::find_browser()
        .ok_or_else(|| "没找到 Edge 或 Chrome，无法启动内置浏览器".to_string())?;
    let profile = state
        .0
        .data_dir
        .join("plugin-data")
        .join("course-import")
        .join("browser-profile");
    let launch_started = std::time::Instant::now();
    let (port, pid) = sched_client::edu_browser::launch(&profile, &browser, target)?;
    if let Ok(mut guard) = edu_port().lock() {
        *guard = Some(port);
    }
    sched_client::edu_browser::write_port_marker(&edu_port_marker(&state), port);
    Ok(json!({
        "port": port,
        "pid": pid,
        "browser": browser.to_string_lossy(),
        "profile": profile.to_string_lossy(),
        "probeMs": probe_ms,
        "launchMs": launch_started.elapsed().as_millis() as u64,
        "elapsedMs": started.elapsed().as_millis() as u64,
    }))
}

/// 抓取内置浏览器当前页面的课表（用户点按钮时才执行一次）。
/// `(async)`：要等页面就绪（最多 12 秒），不能拿主线程去等。
#[tauri::command(async)]
fn edu_browser_capture(state: State<AppState>) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let known = edu_port().lock().ok().and_then(|guard| *guard);
    // 端口丢了（程序重启过）时先看落盘标记、再扫端口段，别让用户为"程序重启"买单。
    let port = match known {
        Some(value) if sched_client::edu_browser::list_targets(value).is_ok() => value,
        _ => {
            let found = resolve_live_port(&state).ok_or_else(|| {
                "还没有启动内置浏览器：先点「用内置浏览器打开教务」".to_string()
            })?;
            if let Ok(mut guard) = edu_port().lock() {
                *guard = Some(found);
            }
            found
        }
    };
    let remote = sched_client::edu_browser::capture(port)?;
    let mut value = remote.get("value").cloned().unwrap_or(Value::Null);
    if value.is_null() {
        return Err("页面没有返回可用的内容（可能还在加载，或该页面没有表格）".to_string());
    }
    // 把耗时带回去：界面直接显示"这一步花了多少毫秒"，下次"慢"就不用靠体感猜。
    if let Some(object) = value.as_object_mut() {
        object.insert(
            "elapsedMs".to_string(),
            json!(started.elapsed().as_millis() as u64),
        );
    }
    Ok(value)
}

/// 内置浏览器当前指向哪个页面（供界面显示"现在抓的是哪一页"）。
#[tauri::command(async)]
fn edu_browser_status(state: State<AppState>) -> Value {
    let port = edu_port()
        .lock()
        .ok()
        .and_then(|guard| *guard)
        .or_else(|| resolve_live_port(&state));
    let Some(port) = port else {
        return json!({ "running": false });
    };
    match sched_client::edu_browser::list_targets(port) {
        Ok(targets) => {
            let picked = sched_client::edu_browser::pick_target(&targets);
            json!({
                "running": true,
                "port": port,
                "pageUrl": picked.as_ref().map(|t| t.url.clone()),
                "pageTitle": picked.as_ref().map(|t| t.title.clone()),
            })
        }
        Err(_) => json!({ "running": false, "port": port }),
    }
}

/// 用系统默认浏览器打开教务入口（登录态、扫码都由浏览器自己处理）。
/// `(async)`：ShellExecuteW 会连带把浏览器冷启动，放在主线程上会卡住界面。
#[tauri::command(async)]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return Err("只允许打开 http/https 地址".to_string());
    }
    open_in_browser(trimmed)
}

#[cfg(windows)]
fn open_in_browser(url: &str) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut core::ffi::c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> *mut core::ffi::c_void;
    }

    let wide = |s: &str| -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    };
    let op = wide("open");
    let target = wide(url);
    // SW_SHOWNORMAL = 1；返回值 > 32 表示成功（ShellExecute 的历史约定）。
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            op.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if result as usize > 32 {
        Ok(())
    } else {
        Err(format!("系统未能打开浏览器（ShellExecute 返回 {result:p}）"))
    }
}

#[cfg(not(windows))]
fn open_in_browser(_url: &str) -> Result<(), String> {
    Err("当前平台未实现浏览器唤起".to_string())
}

/// 列出下载目录里最近的课表候选文件（按修改时间倒序）。
/// `(async)`：要遍历下载目录（可能有上千个文件），不该占着主线程。
#[tauri::command(async)]
fn recent_import_files(limit: Option<usize>) -> Vec<Value> {
    let Some(dir) = sched_client::import_discovery::downloads_dir() else {
        return Vec::new();
    };
    let now_ms = chrono::Utc::now().timestamp_millis();
    sched_client::import_discovery::discover(&dir, limit.unwrap_or(20).min(50), now_ms, 86_400)
        .into_iter()
        .map(|c| {
            json!({
                "name": c.name,
                "path": c.path,
                "modifiedMs": c.modified_ms,
                "size": c.size,
            })
        })
        .collect()
}

/// 读回下载目录里的一个课表文件（只允许下载目录内、白名单扩展名、≤20MB）。
/// `(async)`：单文件最多 20MB，读完再回，不能卡住主线程。
#[tauri::command(async)]
fn read_import_file(path: String) -> Result<Value, String> {
    use sched_client::import_discovery::{is_import_file, is_within_root, MAX_IMPORT_BYTES};

    let Some(root) = sched_client::import_discovery::downloads_dir() else {
        return Err("找不到用户下载目录".to_string());
    };
    let candidate = std::path::PathBuf::from(&path);
    if !is_import_file(&path) {
        return Err("该文件类型不在课表导入白名单内".to_string());
    }
    if !is_within_root(&root, &candidate) {
        return Err("只允许读取下载目录内的文件".to_string());
    }
    let meta = std::fs::metadata(&candidate).map_err(|e| format!("读取文件信息失败：{e}"))?;
    if meta.len() > MAX_IMPORT_BYTES {
        return Err(format!("文件超过上限（{} 字节）", MAX_IMPORT_BYTES));
    }
    let bytes = std::fs::read(&candidate).map_err(|e| format!("读取文件失败：{e}"))?;
    let name = candidate
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("课表")
        .to_string();
    Ok(json!({
        "name": name,
        // 前端按字节数组消费；课表文件通常 <1MB，序列化开销可接受。
        "bytes": bytes,
    }))
}

#[tauri::command(async)]
fn plugin_list(state: State<AppState>) -> Result<Vec<Value>, String> {
    let reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    reg.list()
}

/// CR-01：返回启用中第三方插件的可执行代码；被拒项单独列出供界面提示。
#[tauri::command(async)]
fn plugin_loadables(state: State<AppState>) -> Result<Value, String> {
    let reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    let (loadable, rejected) = reg.loadable()?;
    Ok(json!({ "loadable": loadable, "rejected": rejected }))
}

/// §4.6/§6.1：插件生命周期管理（启用/停用/删旧版本/卸载）。
#[tauri::command(async)]
fn plugin_enable(state: State<AppState>, plugin_id: String, version: String) -> Result<(), String> {
    let mut reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    reg.enable(&plugin_id, &version)
}

#[tauri::command(async)]
fn plugin_disable(state: State<AppState>, plugin_id: String, version: String) -> Result<(), String> {
    let mut reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    reg.disable(&plugin_id, &version)
}

#[tauri::command(async)]
fn plugin_delete_version(
    state: State<AppState>,
    plugin_id: String,
    version: String,
) -> Result<(), String> {
    let mut reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    reg.delete_version(&plugin_id, &version)
}

#[tauri::command(async)]
fn plugin_uninstall(state: State<AppState>, plugin_id: String) -> Result<(), String> {
    let mut reg = PluginRegistry::open(&state.0.data_dir, &state.0.config)?;
    reg.uninstall(&plugin_id)
}

#[tauri::command(async)]
fn data_get(state: State<AppState>, path: String) -> Result<Value, String> {
    let resp = state.0.session.lock().unwrap().get(&path)?;
    Ok(json!({ "status": resp.status, "body": resp.body }))
}

#[tauri::command(async)]
fn config_get(state: State<AppState>) -> Value {
    // A-2：读运行时生效值，改完地址后界面立刻看到新地址（而不是重启前的旧值）。
    let cfg = state.0.effective_config();
    json!({
        "serverUrl": cfg.server_url,
        "certFingerprint": cfg.cert_fingerprint,
        "dataDir": state.0.data_dir.to_string_lossy(),
    })
}

/// ADR-MAIN-35：配置变更落盘后重启生效；指纹变更须用户显式确认（ADR-13 TOFU）。
///
/// A-2：先握手再报成功。顺序固定为「探测 → 落盘 → 运行时重绑」：
/// 探测失败直接返回结构化失败结果且**不写配置**，旧地址/旧指纹原样保留；
/// 这样"填错地址"不可能再出现"保存成功/登录成功"的假象。
#[tauri::command(async)]
fn config_set(
    state: State<AppState>,
    server_url: String,
    cert_fingerprint: String,
    fingerprint_confirmed: bool,
) -> Result<Value, String> {
    let mut cfg = state.0.effective_config();
    if cert_fingerprint != cfg.cert_fingerprint && !fingerprint_confirmed {
        return Err("TOFU: fingerprint change requires explicit user confirmation (ADR-13)".into());
    }
    let probe = sched_client::probe::probe(&server_url, &cert_fingerprint);
    if probe.get("ok").and_then(Value::as_bool) != Some(true) {
        // 未落盘：调用方据此提示具体阶段，并保留原来的服务器配置。
        return Ok(probe);
    }
    cfg.server_url = server_url;
    cfg.cert_fingerprint = cert_fingerprint;
    cfg.save(&state.0.data_dir)?;
    state.0.apply_config(&cfg)?;
    Ok(probe)
}

/// A-2：只探测不保存，供向导在"保存前"给出可执行结论。
#[tauri::command(async)]
fn config_probe(server_url: String, cert_fingerprint: String) -> Value {
    sched_client::probe::probe(&server_url, &cert_fingerprint)
}

/// A-4：显式"重新同步"（清空本地镜像后按游标 0 全量重拉）。
#[tauri::command(async)]
fn sync_resync(state: State<AppState>) -> Result<Value, String> {
    let cookie = state
        .0
        .session
        .lock()
        .unwrap()
        .cookie()
        .map(|c| c.to_string())
        .ok_or_else(|| "AUTH_REQUIRED: not logged in".to_string())?;
    let outcome = state.0.engine.lock().unwrap().full_resync(&cookie)?;
    if !outcome.entities.is_empty() {
        state.0.notify_sync(&outcome.entities);
    }
    Ok(json!({ "applied": outcome.applied, "cursor": outcome.cursor, "entities": outcome.entities }))
}


#[tauri::command(async)]
fn data_dir_migrate(state: State<AppState>, new_dir: String) -> Result<(), String> {
    sched_client::data_dir::migrate_data_dir(
        &state.0.data_dir,
        std::path::Path::new(&new_dir),
        &state.0.config,
    )?;
    Ok(())
}

#[tauri::command(async)]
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

#[tauri::command(async)]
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
    // C-5：启动时静默恢复登录态（后台线程，不阻塞窗口）。
    // 口径：解密失败 → 回登录页；401 → 清本地会话；断网 → **保留**（断网仍可只读，C-4）。
    {
        let state = Arc::clone(&state);
        std::thread::spawn(move || {
            let path = state.data_dir.join("session.bin");
            let Some((token, user)) = sched_client::persist::load(&path) else {
                return;
            };
            let username = user
                .get("username")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            state.session.lock().unwrap().adopt_token(&token, user);
            let outcome = state.session.lock().unwrap().get("/api/v1/users/me");
            match outcome {
                Ok(resp) if resp.status == 200 => {
                    tracing::info!(user = %username, "session restored from store");
                }
                Ok(resp) => {
                    // 401/403：令牌已被服务器吊销或过期，清掉本机会话与文件。
                    tracing::info!(status = resp.status, "stored session rejected; clearing");
                    state.session.lock().unwrap().clear();
                    let _ = sched_client::persist::clear(&path);
                }
                Err(e) => {
                    // 传输失败：保留会话，界面按"数据截至 xx"只读展示（C-4）。
                    tracing::warn!(error = %e, "session validation skipped (offline); keeping token");
                }
            }
        });
    }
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
            open_external_url,
            edu_browser_open,
            edu_browser_capture,
            edu_browser_status,
            recent_import_files,
            read_import_file,
            plugin_list,
            plugin_loadables,
            plugin_enable,
            plugin_disable,
            plugin_delete_version,
            plugin_uninstall,
            config_get,
            config_set,
            config_probe,
            sync_resync,
            data_dir_migrate,
            plugin_install_package,
            app_restart
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}