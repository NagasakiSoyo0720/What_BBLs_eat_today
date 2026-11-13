use crate::error::ApiError;
use axum::Json;
use serde_json::{json, Value};

/// §4.4 例外：免认证公开两份规范（ADR-4）。
pub async fn get_dev_guide() -> Result<Json<Value>, ApiError> {
    Ok(Json(json!({
        "devGuideVersion": sched_core::version::DEV_GUIDE_VERSION,
        "pluginGuideVersion": sched_core::version::PLUGIN_GUIDE_VERSION,
        "devGuide": include_str!("../../../docs/开发改造规范.md"),
        "pluginGuide": include_str!("../../../docs/插件开发规范.md"),
    })))
}