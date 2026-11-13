//! SPEC-3.0 §4.1（用户名段）—— 用户名规范化与结构级校验（纯函数，无 IO）。
//!
//! 用户名自定、不限格式，仅过滤控制字符，长度 1～64（Unicode 字符数），
//! 全局唯一；唯一性按 Unicode NFC 规范化后精确比较（由服务器强制，
//! 本模块只提供规范化与长度校验）。
//!
//! 错误类型复用 `validate::ValidationError`（子A 冻结接口），
//! code 取 `OUT_OF_RANGE`，与 schema 校验器约定一致。

use unicode_normalization::UnicodeNormalization;

use crate::validate::ValidationError;

/// 用户名规范化（§4.1）：
/// 1. 过滤全部控制字符（`char::is_control`，含 NUL、退格、制表符、DEL 等）；
/// 2. Unicode NFC 规范化（组合序列合成预组合形式）。
///
/// 注意：NFC 不做全角→半角折叠（那是 NFKC 的语义）；
/// 全角字符原样保留，仅作组合/分解规范化。
pub fn normalize_username(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .nfc()
        .collect()
}

/// 用户名结构级校验（§4.1）：规范化后长度必须为 1..=64 个 Unicode 字符。
///
/// 返回规范化后的用户名；失败时收集全部错误（当前规则至多一条）。
/// 唯一性约束（NFC 后精确比较、全局唯一）由服务器写路径强制，不在本函数范围。
pub fn validate_username(raw: &str) -> Result<String, Vec<ValidationError>> {
    let normalized = normalize_username(raw);
    let len = normalized.chars().count();
    if len == 0 {
        Err(vec![ValidationError {
            field: "username".to_string(),
            code: "OUT_OF_RANGE".to_string(),
            message: "username must contain 1 to 64 characters after control-character filtering and NFC normalization".to_string(),
        }])
    } else if len > 64 {
        Err(vec![ValidationError {
            field: "username".to_string(),
            code: "OUT_OF_RANGE".to_string(),
            message: "username must contain 1 to 64 characters after control-character filtering and NFC normalization".to_string(),
        }])
    } else {
        Ok(normalized)
    }
}
