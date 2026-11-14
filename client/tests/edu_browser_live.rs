//! 内置浏览器通道的**真机**验证（默认 ignore：会启动一个 Edge/Chrome 实例）。
//!
//! 跑法：`cargo test -p sched-client --test edu_browser_live -- --ignored --nocapture`
//!
//! 它验证的是 CDP 链路本身：启动带调试端口的浏览器 → 找到页面目标 → 用 tungstenite
//! 连上 WebSocket → `Runtime.evaluate` 取回表格 HTML。这条链路如果断了，
//! 「抓取当前页面」按钮就是死的，所以值得留一个能跑的证据。

use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 两个用例都要"启动浏览器 + 挑空闲端口"，并发跑会互相抢端口（先启动的那个还在等绑定时，
/// 后启动的已经把同一个端口选走了）。测试之间必须串行——产品里只有单个用户动作，不存在这问题。
static SERIAL: Mutex<()> = Mutex::new(());

fn write_fixture() -> PathBuf {
    let dir = std::env::temp_dir().join("sched-edu-browser-live");
    std::fs::create_dir_all(&dir).expect("创建临时目录");
    let page = dir.join("schedule.html");
    let mut file = std::fs::File::create(&page).expect("写测试页");
    file.write_all(
        r#"<html><body><table border="1">
<tr><th>节次</th><th>星期一</th><th>星期二</th></tr>
<tr><td>1</td><td>高等数学A 邓镇国 6B-302 1-16周</td><td></td></tr>
<tr><td>2</td><td></td><td>大学物理 李明 6B-201 1-8周</td></tr>
</table></body></html>"#
            .as_bytes(),
    )
    .expect("写入测试页");
    page
}

#[test]
#[ignore = "会启动真实浏览器实例；手动执行"]
fn live_capture_reads_schedule_table() {
    let _guard = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let browser = sched_client::edu_browser::find_browser().expect("本机需要 Edge 或 Chrome");
    let page = write_fixture();
    // 每次用独立的配置目录：上次被强杀的实例会把固定目录带进坏状态。
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let profile = std::env::temp_dir().join(format!("sched-edu-browser-live-{stamp}"));
    let url = format!("file:///{}", page.display().to_string().replace('\\', "/"));

    let (port, pid) = sched_client::edu_browser::launch(&profile, &browser, &url)
        .expect("启动浏览器");

    // 等页面目标出现（冷启动可能几秒）。
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut ready = false;
    let mut last_err = String::from("(未尝试)");
    let mut last_count = 0usize;
    while Instant::now() < deadline {
        match sched_client::edu_browser::list_targets(port) {
            Ok(targets) => {
                last_count = targets.len();
                last_err = String::from("(无错误)");
                if sched_client::edu_browser::pick_target(&targets).is_some() {
                    ready = true;
                    break;
                }
            }
            Err(e) => last_err = e,
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    assert!(
        ready,
        "没有可用页面目标：targets={last_count}，最后一次错误={last_err}"
    );

    let captured = sched_client::edu_browser::capture(port).expect("抓取页面");
    let kind = captured["value"]["kind"].as_str().unwrap_or("");
    let content = captured["value"]["content"].as_str().unwrap_or("");
    assert_eq!(kind, "html", "应识别为表格：{captured}");
    assert!(content.contains("高等数学A"), "抓到的 HTML 里应含课程名");
    assert!(content.contains("星期一"), "抓到的 HTML 里应含星期表头");

    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .output();
    }
}

/// 程序重启（换 exe、崩溃后重开）会丢掉内存里的调试端口，但浏览器窗口还开着。
/// `live_port()` 必须能把在跑的实例捡回来——否则用户会撞上"再点一次打开就 15 秒超时"。
#[test]
#[ignore = "会启动真实浏览器实例；手动执行"]
fn live_port_finds_already_running_instance() {
    let _guard = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let browser = sched_client::edu_browser::find_browser().expect("本机需要 Edge 或 Chrome");
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let profile = std::env::temp_dir().join(format!("sched-edu-browser-port-{stamp}"));

    let (port, pid) = sched_client::edu_browser::launch(&profile, &browser, "about:blank")
        .expect("启动浏览器");

    let found = sched_client::edu_browser::live_port();
    assert_eq!(found, Some(port), "应能在端口段里捡回已在运行的实例");

    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .output();
    }
}
