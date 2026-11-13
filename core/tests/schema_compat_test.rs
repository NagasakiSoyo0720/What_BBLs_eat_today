//! SPEC-3.0 §11.4 —— schema 兼容矩阵：旧读新、新读旧、负向不变量。
//!
//! 夹具在 `fixtures/schema-compat/`，编译期嵌入；兼容性夹具永不删除（§10）。
//! 矩阵只约束结构与类型：未知字段忽略（ADR-7），但必填、类型、枚举与内容
//! 范围不得因版本倾斜而放松。

use sched_core::validate::validate_record;
use serde_json::Value;

const OLD_READS_NEW: &str = include_str!("../../fixtures/schema-compat/v1-old-reads-new.json");
const NEW_READS_OLD: &str = include_str!("../../fixtures/schema-compat/v1-new-reads-old.json");
const NEGATIVE: &str = include_str!("../../fixtures/schema-compat/v1-negative.json");

fn run_matrix(text: &str) {
    let doc: Value = serde_json::from_str(text).expect("fixture JSON");
    let cases = doc["cases"].as_array().expect("cases array");
    assert!(!cases.is_empty(), "fixture must contain cases");
    for case in cases {
        let name = case["name"].as_str().expect("case name");
        let entity = case["entity"].as_str().expect("case entity");
        let payload = &case["payload"];
        match case["expect"].as_str().expect("case expect") {
            "ok" => {
                let result = validate_record(entity, payload);
                assert!(result.is_ok(), "{name}: expected ok, got {:?}", result.err());
            }
            "error" => {
                let errors = validate_record(entity, payload)
                    .expect_err(&format!("{name}: expected validation error"));
                let code = case["code"].as_str().expect("case code");
                let field = case["field"].as_str().expect("case field");
                assert!(
                    errors.iter().any(|e| e.code == code && e.field == field),
                    "{name}: expected {code}/{field}, got {errors:?}"
                );
            }
            other => panic!("{name}: unknown expect value {other}"),
        }
    }
}

#[test]
fn old_client_reads_new_records_ignoring_unknown_fields() {
    run_matrix(OLD_READS_NEW);
}

#[test]
fn new_client_reads_old_records_with_optional_defaults() {
    run_matrix(NEW_READS_OLD);
}

#[test]
fn compatibility_never_relaxes_required_fields_types_and_enums() {
    run_matrix(NEGATIVE);
}

#[test]
fn schema_version_constant_matches_fixtures() {
    assert_eq!(sched_core::types::SCHEMA_VERSION, 1);
}
