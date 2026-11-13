//! SPEC-3.0 §4.1 用户名规范化/校验测试（identity 纯函数）。

use sched_core::identity::{normalize_username, validate_username};
use sched_core::validate::ValidationError;

fn err_username() -> ValidationError {
    ValidationError {
        field: "username".to_string(),
        code: "OUT_OF_RANGE".to_string(),
        message: "username must contain 1 to 64 characters after control-character filtering and NFC normalization".to_string(),
    }
}

#[test]
fn control_characters_are_filtered() {
    // NUL、退格、BEL、制表符、DEL 均为 char::is_control，全部剔除
    assert_eq!(normalize_username("a\u{0}l\u{7}i\u{8}c\u{9}e\u{7f}"), "alice");
    // 剔除后为空 → 长度非法
    assert_eq!(
        validate_username("\u{1}\u{2}\u{1F}"),
        Err(vec![err_username()])
    );
}

#[test]
fn nfc_composing_normalization() {
    // "e" + U+0301 组合重音符 → 预组合 "é"（U+00E9）
    assert_eq!(normalize_username("e\u{301}tian"), "\u{00E9}tian");
    assert_eq!(
        normalize_username("e\u{301}tian"),
        normalize_username("\u{00E9}tian")
    );
    // NFC 规范化后精确比较相等：两种输入形式视为同一用户名
    assert_eq!(
        validate_username("chen\u{00E9}").unwrap(),
        validate_username("chene\u{301}").unwrap()
    );
}

#[test]
fn fullwidth_characters_are_preserved_by_nfc_not_folded() {
    // NFC 不做全角→半角折叠（那是 NFKC 语义）；全角字符原样保留，
    // 长度按 Unicode 字符数计。
    let full = "Ｈｅｌｌｏ";
    assert_eq!(normalize_username(full), full);
    assert_eq!(validate_username(full).unwrap(), full);
    // 全角与半角在 NFC 下是不同的用户名
    assert_ne!(validate_username("Ｌｉ").unwrap(), validate_username("Li").unwrap());
}

#[test]
fn length_boundaries() {
    // 0：空串非法
    assert_eq!(validate_username(""), Err(vec![err_username()]));
    // 1：单字符合法
    assert_eq!(validate_username("陈").unwrap(), "陈");
    // 64：上边界合法
    let s64: String = "陈立火-计科实验班-2024-选课记录-"
        .chars()
        .cycle()
        .take(64)
        .collect();
    assert_eq!(s64.chars().count(), 64);
    assert_eq!(validate_username(&s64).unwrap(), s64);
    // 65：越界非法
    let s65 = format!("{}午", s64);
    assert_eq!(s65.chars().count(), 65);
    assert_eq!(validate_username(&s65), Err(vec![err_username()]));
}

#[test]
fn length_counted_after_normalization_in_unicode_chars() {
    // 组合序列 63 个预组合 "é" + 1 个组合附加形 = 64 个字符（合法）；
    // 未规范化串原始 chars 为 65，规范化后必须按 64 计。
    let base: String = std::iter::repeat('\u{00E9}').take(63).collect();
    let raw = format!("{}e\u{301}", base);
    assert_eq!(raw.chars().count(), 65);
    let ok = validate_username(&raw).unwrap();
    assert_eq!(ok.chars().count(), 64);
    // 再加一个字符就超限
    let too_long = format!("{}z", raw);
    assert!(validate_username(&too_long).is_err());
}

#[test]
fn validate_returns_normalized_form() {
    // 控制字符过滤 + NFC 组合，validate 返回规范化结果
    assert_eq!(
        validate_username("li\u{1}xue e\u{301}hua").unwrap(),
        "lixue éhua"
    );
    assert_eq!(
        normalize_username("lixue e\u{301}hua"),
        validate_username("lixue e\u{301}hua").unwrap()
    );
}
