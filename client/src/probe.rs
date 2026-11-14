//! A-2/A-3：保存服务器配置前的握手探测（只探测、不落盘）。
//!
//! 为什么不能"先存再登录"：配置一旦落盘，界面就会拿着旧的内存客户端去登录成功，
//! 于是"地址填错了"却提示"登录成功"——用户随后发布的数据全落在错的服务器上。
//! 本模块只用候选地址 + 候选指纹建一个钉扎客户端，`GET /api/v1/hello`（免认证），
//! 把失败归到 dns / network / tls / http / schema 的具体阶段，供界面给出可执行建议。

use crate::http::{HttpError, PinnedClient};
use serde_json::{json, Value};

/// 失败阶段（与前端 frontend/src/errors.ts 的 ErrorStage 同名）。
fn stage_of(err: &HttpError) -> &'static str {
    match err {
        HttpError::Tls(_) => "tls",
        HttpError::Transport(msg) => {
            let lower = msg.to_lowercase();
            if lower.contains("dns") || lower.contains("lookup") || lower.contains("resolve") {
                "dns"
            } else {
                "network"
            }
        }
    }
}

fn fail(stage: &str, message: String) -> Value {
    json!({ "ok": false, "stage": stage, "message": message })
}

/// 用候选配置做一次握手。返回结构固定的 JSON，永不 `Err`（失败也是一条可读结果）。
pub fn probe(server_url: &str, fingerprint: &str) -> Value {
    if server_url.trim().is_empty() {
        return fail("dns", "服务器地址为空".to_string());
    }
    if !server_url.trim().to_lowercase().starts_with("http") {
        return fail("dns", format!("服务器地址需以 https:// 开头：{server_url}"));
    }
    let client = match PinnedClient::new(server_url, fingerprint) {
        Ok(c) => c,
        Err(e) => return fail(stage_of(&e), e.to_string()),
    };
    match client.get("/api/v1/hello", None) {
        Ok(resp) if resp.status == 200 => {
            let schema_min = resp.body.get("schemaMin").and_then(Value::as_i64);
            let schema_max = resp.body.get("schemaMax").and_then(Value::as_i64);
            // §5.2：区间外即不兼容，握手阶段就拦下来，不留到同步时才发现。
            if let (Some(min), Some(max)) = (schema_min, schema_max) {
                let current = sched_core::types::SCHEMA_VERSION;
                if current < min || current > max {
                    return fail(
                        "schema",
                        format!("客户端 schema {current} 不在服务器区间 [{min}, {max}] 内，请获取配套安装包"),
                    );
                }
            }
            json!({
                "ok": true,
                "stage": "ok",
                "message": "握手成功",
                "hello": {
                    "serverVersion": resp.body.get("serverVersion").cloned().unwrap_or(Value::Null),
                    "schemaMin": schema_min,
                    "schemaMax": schema_max,
                    "serverTime": resp.body.get("serverTime").cloned().unwrap_or(Value::Null),
                }
            })
        }
        Ok(resp) => {
            let code = resp.body.get("code").and_then(Value::as_str).unwrap_or("UNKNOWN");
            let msg = resp.body.get("message").and_then(Value::as_str).unwrap_or("");
            fail("http", format!("hello 返回 {}：{} {}", resp.status, code, msg))
        }
        Err(e) => fail(stage_of(&e), e.to_string()),
    }
}
