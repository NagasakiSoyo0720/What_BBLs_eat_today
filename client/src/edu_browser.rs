//! 内置浏览器通道：用系统自带 Edge/Chrome 的 DevTools 协议（CDP）读教务页面。
//!
//! 为什么走这条路（而不是内嵌 WebView）：Tauri 的 capabilities 是**编译期静态**的，
//! 无法按用户运行时填的学校域名授权远程 IPC；给远程页开 IPC 又等于把命令暴露给任意站点。
//! 而"启动一个独立的浏览器实例 + 只读它当前页面的文本"不需要任何 IPC 授权：
//! 程序只是这台浏览器的一个本地 CDP 客户端。
//!
//! 边界（ADR-10 / §8.5）：
//! - 调试端口只绑 `127.0.0.1`；浏览器用**独立 user-data-dir**（在插件私有目录下），
//!   不碰用户日常浏览器的登录数据。
//! - 程序**不读 cookie、不注入持久脚本**：只在用户点「抓取」时执行一次取文本的表达式。
//! - 账号密码始终由用户在浏览器窗口里输入，不经过本程序的任何代码路径。

use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

/// CDP 的首选端口；被占用时向后顺延。
pub const BASE_PORT: u16 = 9333;
const PORT_TRIES: u16 = 20;

/// 取当前页面的整页快照：课表表格 + 整页可见文本 + 标题块。
///
/// 为什么不再只回传一个 `<table>`：学期、学号、班级这些字段在正方模板里常放在
/// 表格首行的 `<h6>`，在强智/URP 里又常放在表格外的页头。只认"含星期的表格"
/// 会把它们连根切掉——页面上看得见，抓回来却没有。现在一次取数同时带回：
/// - `content`：最像课表的那个表格的 `outerHTML`（没有则退化为整页文本），旧消费不变；
/// - `pageText`：`body.innerText` 截断 30k，供元信息正则提取；
/// - `heads`：标题类元素的短文本，优先于整页正文参与学期匹配。
/// 仍然只读一次、只读文本，不碰 cookie、不注入脚本（ADR-10 / §8.5）。
const CAPTURE_EXPR: &str = r#"(() => {
  const clean = (value) => (value || "").replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").trim();
  const textOf = (el) => (el && (el.innerText || "")) || "";
  const looksLikeSchedule = (el) => /星期|周一|周二|周三|周一至/.test(textOf(el));
  const tables = Array.from(document.querySelectorAll("table"));
  let best = null;
  for (const table of tables) {
    if (looksLikeSchedule(table)) { best = table; break; }
  }
  if (!best && tables.length === 1) best = tables[0];
  const html = best ? best.outerHTML : "";
  const pageText = clean(document.body ? document.body.innerText : "").slice(0, 30000);
  // 学期下拉框通常列着多个学期（含历史学期）：只取「当前选中项」，
  // 并放在 heads 之前，避免整页正则先撞上旧学期。
  const selected = [];
  const form = [];
  document.querySelectorAll("select").forEach((sel) => {
    const option = sel.options && sel.options[sel.selectedIndex];
    const value = clean(option ? option.text : "");
    if (value !== "") {
      if (selected.indexOf(value) === -1) selected.push(value);
      form.push({ name: sel.name || "", id: sel.id || "", text: value });
    }
  });
  const heads = [];
  const titleNodes = document.querySelectorAll("h1,h2,h3,h4,h5,h6,.title,.header,.banner,#header,.navbar");
  for (const node of titleNodes) {
    const value = clean(node.innerText);
    if (value !== "" && value.length <= 200 && heads.indexOf(value) === -1) heads.push(value);
    if (heads.length >= 40) break;
  }
  const hints = selected.concat(heads);
  return {
    kind: html ? "html" : "text",
    content: html || pageText,
    pageText: pageText,
    heads: hints,
    form: form,
    tables: tables.length,
    url: location.href,
    title: document.title
  };
})()"#;

/// 就绪探针：只回答"这页加载完了吗、有没有正文"，不搬运任何页面内容。
///
/// 为什么要它：CDP 的页面目标在导航刚开始时就存在了，此时 `document.body` 还是空的。
/// 早先"目标一出现就取数"的做法会在冷启动后抢在 `loading` 阶段执行，
/// 取回 `{kind:"text", content:""}`，界面上就是"抓到的页面是空的"——明明页面就在那儿。
const PROBE_EXPR: &str = r#"(() => {
  const body = document.body;
  const tables = document.querySelectorAll("table");
  let schedule = false;
  for (let i = 0; i < tables.length; i += 1) {
    if (/星期|周一|周二|星期三/.test(tables[i].innerText || "")) { schedule = true; break; }
  }
  return {
    ready: document.readyState,
    bodyLen: body ? (body.innerText || "").length : 0,
    tables: tables.length,
    schedule: schedule,
    url: location.href,
    title: document.title
  };
})()"#;

/// 页面就绪的最长等待；超时后仍会取一次，并把"卡在哪一页"讲清楚。
const READY_TIMEOUT: Duration = Duration::from_secs(12);
const READY_POLL: Duration = Duration::from_millis(300);

/// 启动浏览器后等调试端口的最长时间（原为 15 秒）。
/// 正常冷启动 0.7–3 秒；等不到的绝大多数情况是"被并进既有实例、这个端口永远不会绑上"，
/// 那种情况靠 `try_wait` 立刻就能判出来，不需要靠超时兜底。
const LAUNCH_TIMEOUT: Duration = Duration::from_secs(8);
const LAUNCH_POLL: Duration = Duration::from_millis(120);

/// 找一个可用的系统浏览器（Windows 上 Edge 一定存在）。
pub fn find_browser() -> Option<PathBuf> {
    const CANDIDATES: &[&str] = &[
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ];
    CANDIDATES
        .iter()
        .map(PathBuf::from)
        .find(|path| path.is_file())
        .or_else(|| {
            // 兜底：从环境变量里找常见安装位置（避免写死盘符）。
            std::env::var_os("LOCALAPPDATA")
                .map(|base| PathBuf::from(base).join(r"Google\Chrome\Application\chrome.exe"))
                .filter(|path| path.is_file())
        })
}

/// 端口是否已被占用。
///
/// 用「连一下」而不是「bind 一下」来判断：在 Windows 上 bind 过的端口会短暂进入
/// 保留状态，浏览器随后再去 bind 同一端口会失败，表现为"浏览器起来了但调试端口死活连不上"。
///
/// 超时必须短（60ms）：环回口要么立刻 RST，要么就是一个不吃连接的怪端口，
/// 等满只会把 20 个端口的选号过程拖成十几秒。
fn port_busy(port: u16) -> bool {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(60)).is_ok()
}

/// 快探：这个端口上是不是真的坐着一个 CDP 调试端。
///
/// 为什么不能用 `http_get`（800ms 连接 + 800ms 读）来扫：用户的机器上 9333–9352 里
/// 完全可能有别的软件——它**接受 TCP 连接却不说 HTTP**，于是每次探测都要等满读超时。
/// 20 个端口 × 800ms ≈ 16 秒，正好是界面里那个 `16840 ms`。
/// 这里把连接/读都压到百毫秒级，扫满 20 个端口最坏也就 2 秒左右。
pub fn cdp_alive(port: u16) -> bool {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(100)) else {
        return false;
    };
    if stream
        .set_read_timeout(Some(Duration::from_millis(150)))
        .is_err()
    {
        return false;
    }
    let request =
        format!("GET /json/version HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if std::io::Write::write_all(&mut stream, request.as_bytes()).is_err() {
        return false;
    }
    let mut buffer = [0u8; 256];
    match std::io::Read::read(&mut stream, &mut buffer) {
        Ok(0) => false,
        Ok(n) => String::from_utf8_lossy(&buffer[..n]).starts_with("HTTP/1."),
        Err(_) => false,
    }
}

/// 端口标记文件：把上次启动成功的调试端口记在本机，程序重启后一次探测就能接上。
///
/// 内存里的 `EDU_PORT` 一重启就没了；没有标记文件就只能扫端口段。
/// 有了它，正常路径（同一台机器、同一个实例）连扫描都不需要。
pub fn read_port_marker(path: &Path) -> Option<u16> {
    std::fs::read_to_string(path).ok()?.trim().parse().ok()
}

pub fn write_port_marker(path: &Path, port: u16) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(path, port.to_string());
}

/// 找一台**已经在跑**的调试浏览器。
///
/// 为什么需要：端口只记在内存里，程序一重启（升级换 exe、崩溃后重开）就丢了，
/// 而浏览器窗口还开着、教务还登录着。此时若按"没端口 → 重新启动"，Edge 会把新进程
/// 合并进既有实例、新端口永远绑不上，最后以超时收场，用户看到的就是"无法抓取"。
/// 所以扫一遍端口段，捡回已经在跑的那个实例（用短超时快探，别拿 800ms 去打 20 个口）。
pub fn live_port() -> Option<u16> {
    (BASE_PORT..BASE_PORT + PORT_TRIES).find(|port| cdp_alive(*port))
}

/// 启动一个带调试端口的独立浏览器实例，返回 `(实际端口, 进程号)`。
pub fn launch(profile_dir: &Path, browser: &Path, url: &str) -> Result<(u16, u32), String> {
    std::fs::create_dir_all(profile_dir)
        .map_err(|e| format!("创建浏览器配置目录失败：{e}"))?;
    let port = (BASE_PORT..BASE_PORT + PORT_TRIES)
        .find(|p| !port_busy(*p))
        .ok_or_else(|| "找不到空闲的本地调试端口".to_string())?;
    let mut command = Command::new(browser);
    command
        .arg(format!("--remote-debugging-port={port}"))
        .arg(format!("--user-data-dir={}", profile_dir.display()))
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg("--disable-features=msEdgeSidebarV2")
        .arg(url)
        // 浏览器必须脱离本进程的作业/控制台：否则它会被当成子进程受限
        // （沙箱里会直接连不上调试端口，表现为"起来了但没响应"）。
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        command.creation_flags(0x0000_0008 | 0x0000_0200);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("启动浏览器失败：{e}"))?;
    let pid = child.id();

    // 等调试端口真正可用再做后续动作（冷启动通常 0.7–3 秒）。
    //
    // 关键：Edge 对"同一 user-data-dir"是单实例。如果已有窗口开着，这次 spawn 出来的进程会
    // 立刻退出、端口永远绑不上——旧实现只能干等满 15 秒再报错（实测 16.1 秒），
    // 而这期间命令是同步执行、整个界面都动不了。这里用 `try_wait` 提前识别"进程已退出"，
    // 再从端口段里把既有实例捡回来，把 16 秒压到 1 秒以内。
    let deadline = std::time::Instant::now() + LAUNCH_TIMEOUT;
    while std::time::Instant::now() < deadline {
        if http_get(port, "/json/version").is_ok() {
            return Ok((port, pid));
        }
        if matches!(child.try_wait(), Ok(Some(_))) {
            break;
        }
        std::thread::sleep(LAUNCH_POLL);
    }

    // 被合并的情况：调试端口在既有实例上（可能是别的号码）。
    if let Some(existing) = live_port() {
        return Ok((existing, pid));
    }

    let _ = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .spawn();
    Err(format!(
        "浏览器没能开出调试端口 {port}。\n\
         常见原因：已有一个使用同一配置目录、但没有调试端口的浏览器窗口开着。\n\
         把这些窗口全部关掉，再点一次「用内置浏览器打开教务」。"
    ))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CdpTarget {
    pub ws_url: String,
    pub url: String,
    pub title: String,
}

fn target_usable(t: &CdpTarget) -> bool {
    t.ws_url.starts_with("ws://")
        && !t.url.starts_with("devtools://")
        && !t.url.starts_with("chrome://")
        && !t.url.starts_with("edge://")
}

/// 所有可抓取的页面目标，**后打开的排在前面**（用户刚切过去的课表页优先）。
pub fn usable_targets(list: &[CdpTarget]) -> Vec<CdpTarget> {
    let mut out: Vec<CdpTarget> = list
        .iter()
        .filter(|t| target_usable(t) && t.url != "about:blank")
        .cloned()
        .collect();
    out.reverse();
    if out.is_empty() {
        out = list.iter().filter(|t| target_usable(t)).cloned().collect();
        out.reverse();
    }
    out
}

/// 从 `/json` 里挑一个可抓取的页面目标（优先非 `chrome://`、非空白页）。
pub fn pick_target(list: &[CdpTarget]) -> Option<CdpTarget> {
    usable_targets(list).into_iter().next()
}

/// 把已经在运行的浏览器窗口提到前台。
///
/// 为什么需要：窗口已经开着时再点「用内置浏览器打开教务」，旧实现只是返回"复用"，
/// 屏幕上没有任何变化——用户看到的是"点了没反应"，体感就成了"很慢"。
/// `Page.bringToFront` 会让该标签页获得焦点并抬起窗口。
pub fn bring_to_front(port: u16) -> Result<(), String> {
    let targets = list_targets(port)?;
    let target = pick_target(&targets).ok_or_else(|| "没有可用的页面目标".to_string())?;
    let (mut socket, _) =
        tungstenite::connect(&target.ws_url).map_err(|e| format!("连接页面调试通道失败：{e}"))?;
    // 读超时只影响"等回话"，不影响前置动作本身：拿不到回话也照常返回。
    if let tungstenite::stream::MaybeTlsStream::Plain(stream) = socket.get_ref() {
        let _ = stream.set_read_timeout(Some(Duration::from_millis(600)));
    }
    let request = serde_json::json!({ "id": 1, "method": "Page.bringToFront" });
    socket
        .send(tungstenite::Message::Text(request.to_string().into()))
        .map_err(|e| format!("发送前置指令失败：{e}"))?;
    // 回不回话都不影响结果：这一步只是尽力而为。
    let _ = socket.read();
    Ok(())
}

fn http_get(port: u16, path: &str) -> Result<String, String> {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(800))
        .map_err(|e| format!("连不上本地调试端口 {port}：{e}"))?;
    stream
        .set_read_timeout(Some(Duration::from_millis(800)))
        .map_err(|e| e.to_string())?;
    let request = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    std::io::Write::write_all(&mut stream, request.as_bytes()).map_err(|e| e.to_string())?;

    // 不能指望服务端一定关连接：CDP 有时候保持 keep-alive。
    // 所以按「读到 EOF 或读超时」收尾，再按 Content-Length 截断，超时不清空已读数据。
    let mut buffer: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        match std::io::Read::read(&mut stream, &mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buffer.extend_from_slice(&chunk[..n]);
                if let Some(body_start) = find_header_end(&buffer) {
                    if let Some(len) = content_length(&buffer[..body_start]) {
                        if buffer.len() >= body_start + len {
                            break;
                        }
                    }
                }
            }
            Err(err)
                if err.kind() == std::io::ErrorKind::WouldBlock
                    || err.kind() == std::io::ErrorKind::TimedOut =>
            {
                break
            }
            Err(err) => return Err(err.to_string()),
        }
    }

    let Some(body_start) = find_header_end(&buffer) else {
        return Err("调试端口响应格式异常（没有响应头结束符）".to_string());
    };
    let length = content_length(&buffer[..body_start]);
    let body = &buffer[body_start..];
    let slice = match length {
        Some(len) if body.len() >= len => &body[..len],
        _ => body,
    };
    Ok(String::from_utf8_lossy(slice).to_string())
}

fn find_header_end(buffer: &[u8]) -> Option<usize> {
    buffer.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4)
}

fn content_length(headers: &[u8]) -> Option<usize> {
    let text = String::from_utf8_lossy(headers).to_ascii_lowercase();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("content-length:") {
            return rest.trim().parse::<usize>().ok();
        }
    }
    None
}

/// 列出浏览器当前的页面目标。
pub fn list_targets(port: u16) -> Result<Vec<CdpTarget>, String> {
    let body = http_get(port, "/json")?;
    let parsed: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("解析目标列表失败：{e}"))?;
    let Some(items) = parsed.as_array() else {
        return Ok(Vec::new());
    };
    Ok(items
        .iter()
        .filter(|item| item["type"] == "page")
        .map(|item| CdpTarget {
            ws_url: item["webSocketDebuggerUrl"].as_str().unwrap_or("").to_string(),
            url: item["url"].as_str().unwrap_or("").to_string(),
            title: item["title"].as_str().unwrap_or("").to_string(),
        })
        .collect())
}

fn evaluate_on(ws_url: &str, expression: &str) -> Result<serde_json::Value, String> {
    let (mut socket, _) = tungstenite::connect(ws_url)
        .map_err(|e| format!("连接页面调试通道失败：{e}"))?;
    let request = serde_json::json!({
        "id": 1,
        "method": "Runtime.evaluate",
        "params": { "expression": expression, "returnByValue": true, "awaitPromise": true }
    });
    socket
        .send(tungstenite::Message::Text(request.to_string().into()))
        .map_err(|e| format!("发送取数指令失败：{e}"))?;

    // 读到 id=1 的响应为止；期间可能先来若干事件消息。
    for _ in 0..64 {
        let msg = socket
            .read()
            .map_err(|e| format!("读取页面响应失败：{e}"))?;
        let text = match msg {
            tungstenite::Message::Text(t) => t.to_string(),
            tungstenite::Message::Binary(b) => String::from_utf8_lossy(&b).to_string(),
            tungstenite::Message::Close(_) => break,
            _ => continue,
        };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
            continue;
        };
        if value["id"] != 1 {
            continue;
        }
        if let Some(err) = value.get("error") {
            return Err(format!("页面返回错误：{err}"));
        }
        return Ok(value["result"]["result"].clone());
    }
    Err("没有等到页面的取数结果（页面可能还在加载）".to_string())
}

/// 抓取当前页面的课表文本/HTML。
///
/// 顺序（也是踩出来的）：先等页面**真的就绪**（`readyState=complete` 且正文非空），
/// 再执行一次取数表达式。多标签页时后打开的优先，就绪的那个先抓。
/// 返回体里附带 `pageUrl`/`pageTitle`，让界面能说清"抓的是哪一页"，
/// 而不是让用户对着"页面是空的"发愣。
pub fn capture(port: u16) -> Result<serde_json::Value, String> {
    let deadline = std::time::Instant::now() + READY_TIMEOUT;
    let mut seen = String::from("(还没有可抓取的页面)");
    let mut fallback: Option<(CdpTarget, serde_json::Value)> = None;

    loop {
        let targets = list_targets(port).map_err(|e| {
            format!("内置浏览器已关闭或调试端口不可达（{e}）：重新点「用内置浏览器打开教务」再抓取")
        })?;
        if targets.is_empty() {
            seen = "(浏览器里没有打开的页面)".to_string();
        }
        for target in usable_targets(&targets) {
            let probe = match evaluate_on(&target.ws_url, PROBE_EXPR) {
                Ok(value) => value,
                Err(err) => {
                    seen = format!("{}（探针失败：{err}）", target.url);
                    continue;
                }
            };
            let ready = probe["value"]["ready"].as_str().unwrap_or("");
            let body_len = probe["value"]["bodyLen"].as_u64().unwrap_or(0);
            let has_schedule = probe["value"]["schedule"].as_bool().unwrap_or(false);
            let title = probe["value"]["title"].as_str().unwrap_or(&target.title);
            seen = format!("{title}（{}，readyState={ready}）", target.url);
            // 两种就绪都算数：①整页加载完且有正文；②课表表格已经画出来了。
            // 正方页面常挂着长尾请求（统计/轮询），`complete` 可能晚好几秒；
            // 表格既然已经在 DOM 里，就没必要再等——这一步能把体感从秒级压到亚秒级。
            if !has_schedule && (ready != "complete" || body_len == 0) {
                continue;
            }
            // 就绪且有正文：此刻才执行一次取数表达式。
            let captured = evaluate_on(&target.ws_url, CAPTURE_EXPR)?;
            let empty = captured["value"]["content"]
                .as_str()
                .map(|text| text.trim().is_empty())
                .unwrap_or(true);
            if !empty {
                return Ok(with_page_info(captured, &target, title));
            }
            if fallback.is_none() {
                fallback = Some((target.clone(), captured));
            }
        }
        if std::time::Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(READY_POLL);
    }

    if let Some((target, captured)) = fallback {
        return Ok(with_page_info(captured, &target, &target.title));
    }
    Err(format!(
        "页面在 {} 秒内没有加载出内容（当前：{seen}）。确认浏览器停在课表页、而不是登录页或空白页。",
        READY_TIMEOUT.as_secs()
    ))
}

/// 把"抓的是哪一页"塞进返回体，供界面显示。
fn with_page_info(
    mut captured: serde_json::Value,
    target: &CdpTarget,
    title: &str,
) -> serde_json::Value {
    if let Some(object) = captured["value"].as_object_mut() {
        object.insert("pageUrl".to_string(), serde_json::json!(target.url));
        object.insert("pageTitle".to_string(), serde_json::json!(title));
    }
    captured
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(url: &str, ws: &str) -> CdpTarget {
        CdpTarget {
            ws_url: ws.to_string(),
            url: url.to_string(),
            title: String::new(),
        }
    }

    #[test]
    fn pick_target_skips_internal_and_blank_pages() {
        let list = vec![
            target("devtools://devtools/bundled/inspector.html", "ws://x/1"),
            target("about:blank", "ws://x/2"),
            target("https://jw.example.edu.cn/jwglxt/kbcx", "ws://x/3"),
        ];
        assert_eq!(pick_target(&list).unwrap().ws_url, "ws://x/3");
    }

    #[test]
    fn pick_target_returns_none_when_nothing_usable() {
        let list = vec![target("chrome://newtab", "ws://x/1")];
        assert!(pick_target(&list).is_none());
    }

    #[test]
    fn pick_target_prefers_last_real_page() {
        let list = vec![
            target("https://a.example/1", "ws://x/1"),
            target("https://a.example/2", "ws://x/2"),
        ];
        assert_eq!(pick_target(&list).unwrap().ws_url, "ws://x/2");
    }

    #[test]
    fn usable_targets_are_ordered_newest_first() {
        let list = vec![
            target("https://a.example/login", "ws://x/1"),
            target("edge://newtab", "ws://x/2"),
            target("https://a.example/kbcx", "ws://x/3"),
        ];
        let ordered: Vec<String> = usable_targets(&list).into_iter().map(|t| t.url).collect();
        assert_eq!(
            ordered,
            vec![
                "https://a.example/kbcx".to_string(),
                "https://a.example/login".to_string()
            ]
        );
    }

    #[test]
    fn probe_reports_readiness_without_shipping_content() {
        assert!(PROBE_EXPR.contains("readyState"));
        assert!(PROBE_EXPR.contains("bodyLen"));
        assert!(PROBE_EXPR.contains("schedule"));
        // 探针只回答"好了没、有没有课表"，不搬运页面内容。
        assert!(!PROBE_EXPR.contains("outerHTML"));
        assert!(!PROBE_EXPR.contains("content"));
    }

    #[test]
    fn header_end_and_content_length_are_parsed() {
        let raw = b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\n[{}]";
        let end = find_header_end(raw).unwrap();
        assert_eq!(end, 38);
        assert_eq!(content_length(&raw[..end]), Some(4));
    }

    #[test]
    fn missing_content_length_returns_none() {
        let raw = b"HTTP/1.1 200 OK\r\nHost: x\r\n\r\n";
        let end = find_header_end(raw).unwrap();
        assert_eq!(content_length(&raw[..end]), None);
    }

    #[test]
    fn percent_encoded_body_is_kept_as_is() {
        let raw = b"HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\nhello world";
        let end = find_header_end(raw).unwrap();
        let body = &raw[end..];
        assert_eq!(body.len(), 11);
        assert_eq!(std::str::from_utf8(body).unwrap(), "hello world");
    }

    #[test]
    fn capture_expression_targets_schedule_table() {
        assert!(CAPTURE_EXPR.contains("table"));
        assert!(CAPTURE_EXPR.contains("outerHTML"));
        assert!(CAPTURE_EXPR.contains("innerText"));
    }

    #[test]
    fn capture_expression_ships_page_text_and_heads() {
        // 学期/学号可能在表格外：整页文本与标题块必须一起回传，否则解析层拿不到。
        assert!(CAPTURE_EXPR.contains("pageText"));
        assert!(CAPTURE_EXPR.contains("heads"));
        assert!(CAPTURE_EXPR.contains("30000"));
    }
}
