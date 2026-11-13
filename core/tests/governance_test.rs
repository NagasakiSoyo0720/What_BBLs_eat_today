//! SPEC-3.0 §11.11 / ADR-8 / §4.2 / §7.5 —— 治理纯函数测试。
//!
//! 覆盖：threshold n=1..6 逐一断言；6 人 4 票达到即过；6 人 3 反对数学否决；
//! abstain 不影响；快照外票忽略；改票以 votes 当前态重算；
//! 终态不可迁移；非提案人不可撤回；投票窗口与选民快照校验；
//! 提案字段篡改（除 status/decided_at 外）被拒。

use sched_core::governance::{
    can_transition_proposal, compute_threshold, tally_votes, validate_vote,
    validate_proposal_mutation,
};
use sched_core::types::{
    Ballot, ProposalElectorate, ProposalStatus, UpdateProposal, Vote,
};

// ---------------------------------------------------------------------------
// 真实形态测试数据构造
// ---------------------------------------------------------------------------

const PROPOSER: &str = "11111111-1111-4111-8111-111111111111";
const E2: &str = "22222222-2222-4222-8222-222222222222";
const E3: &str = "33333333-3333-4333-8333-333333333333";
const E4: &str = "44444444-4444-4444-8444-444444444444";
const E5: &str = "55555555-5555-4555-8555-555555555555";
const E6: &str = "66666666-6666-4666-8666-666666666666";
const OUTSIDER: &str = "99999999-9999-4999-8999-999999999999";

/// 构造 6 人快照提案（threshold = ceil(12/3) = 4，冻结字段）。
fn proposal_six(status: ProposalStatus) -> UpdateProposal {
    UpdateProposal {
        id: "p-sched-sync-0001-4a3f-9b1c-d2e5f7a80b34".to_string(),
        title: "sync-protocol v3.1 内核更新".to_string(),
        reason: "ADR-8：同步协议字节变更，需全体 active 用户表决".to_string(),
        package_name: "sched-core-3.1.0-x86_64.zip".to_string(),
        package_sha256:
            "9b74c9897bac770ffc029102a200c5de88eeea8297d69eb5e8f4e0a1d4e7c3a5"
                .to_string(),
        proposer_id: PROPOSER.to_string(),
        electorate_size: 6,
        threshold: compute_threshold(6),
        status,
        created_at: "2026-03-02T08:15:00Z".to_string(),
        decided_at: None,
        schema_version: 1,
    }
}

/// 快照当时全体 active 用户 = 6 人（含提案人）。
fn electorate_six(proposal_id: &str) -> Vec<ProposalElectorate> {
    [PROPOSER, E2, E3, E4, E5, E6]
        .iter()
        .map(|u| ProposalElectorate {
            proposal_id: proposal_id.to_string(),
            user_id: u.to_string(),
            schema_version: 1,
        })
        .collect()
}

fn vote(proposal_id: &str, user_id: &str, ballot: Ballot) -> Vote {
    Vote {
        proposal_id: proposal_id.to_string(),
        user_id: user_id.to_string(),
        ballot,
        updated_at: "2026-03-02T09:00:00Z".to_string(),
        schema_version: 1,
    }
}

fn votes(
    proposal_id: &str,
    ballots: &[(&str, Ballot)],
) -> Vec<Vote> {
    ballots
        .iter()
        .map(|(u, b)| vote(proposal_id, u, b.clone()))
        .collect()
}

fn err_field(errs: &[sched_core::validate::ValidationError], field: &str) -> bool {
    errs.iter().any(|e| e.field == field && e.code == "CONSTRAINT_VIOLATION")
}

// ---------------------------------------------------------------------------
// compute_threshold：n=1..6 逐一断言
// ---------------------------------------------------------------------------

#[test]
fn threshold_n_1_to_6_exact_values() {
    assert_eq!(compute_threshold(1), 1);
    assert_eq!(compute_threshold(2), 2);
    assert_eq!(compute_threshold(3), 2);
    assert_eq!(compute_threshold(4), 3);
    assert_eq!(compute_threshold(5), 4);
    assert_eq!(compute_threshold(6), 4);
}

#[test]
fn threshold_is_ceiling_not_rounding() {
    // ceil(2n/3)：n=7→5, n=8→6, n=9→6, n=10→7 —— 若用四舍五入 n=7 会得 4
    assert_eq!(compute_threshold(7), 5);
    assert_eq!(compute_threshold(8), 6);
    assert_eq!(compute_threshold(9), 6);
    assert_eq!(compute_threshold(10), 7);
}

// ---------------------------------------------------------------------------
// tally_votes
// ---------------------------------------------------------------------------

#[test]
fn six_person_four_approve_reaches_threshold_approved() {
    // ADR-8：6 人 = 4 票，达到即通过（>= threshold）
    let p = proposal_six(ProposalStatus::Voting);
    let el = electorate_six(&p.id);
    let vs = votes(
        &p.id,
        &[
            (PROPOSER, Ballot::Approve),
            (E2, Ballot::Approve),
            (E3, Ballot::Approve),
            (E4, Ballot::Approve),
        ],
    );
    assert_eq!(tally_votes(&p, &el, &vs), ProposalStatus::Approved);
}

#[test]
fn three_approve_of_six_still_voting() {
    let p = proposal_six(ProposalStatus::Voting);
    let el = electorate_six(&p.id);
    let vs = votes(
        &p.id,
        &[(PROPOSER, Ballot::Approve), (E2, Ballot::Approve), (E3, Ballot::Approve)],
    );
    assert_eq!(tally_votes(&p, &el, &vs), ProposalStatus::Voting);
}

#[test]
fn three_reject_mathematically_vetoes_six_person_proposal() {
    // 6 人 threshold=4：3 赞成可达上限 = 6-4 = 2 票；3 > 2 → rejected
    let p = proposal_six(ProposalStatus::Voting);
    let el = electorate_six(&p.id);
    let vs = votes(
        &p.id,
        &[(E2, Ballot::Reject), (E3, Ballot::Reject), (E4, Ballot::Reject)],
    );
    assert_eq!(tally_votes(&p, &el, &vs), ProposalStatus::Rejected);
}

#[test]
fn two_reject_not_yet_mathematical_veto() {
    // reject_count 2 == 6 - 4，不满足严格大于 → 仍 voting
    let p = proposal_six(ProposalStatus::Voting);
    let el = electorate_six(&p.id);
    let vs = votes(&p.id, &[(E2, Ballot::Reject), (E3, Ballot::Reject)]);
    assert_eq!(tally_votes(&p, &el, &vs), ProposalStatus::Voting);
}

#[test]
fn approve_wins_before_mathematical_veto_check() {
    // 3 approve + 3 reject：approve < 4，reject 3 > 2 → rejected；
    // 而 4 approve + 2 reject → approved（达线优先）
    let p = proposal_six(ProposalStatus::Voting);
    let el = electorate_six(&p.id);
    let rejected = votes(
        &p.id,
        &[
            (PROPOSER, Ballot::Approve),
            (E2, Ballot::Approve),
            (E3, Ballot::Approve),
            (E4, Ballot::Reject),
            (E5, Ballot::Reject),
            (E6, Ballot::Reject),
        ],
    );
    assert_eq!(tally_votes(&p, &el, &rejected), ProposalStatus::Rejected);

    let p2 = proposal_six(ProposalStatus::Voting);
    let approved = votes(
        &p2.id,
        &[
            (PROPOSER, Ballot::Approve),
            (E2, Ballot::Approve),
            (E3, Ballot::Approve),
            (E4, Ballot::Approve),
            (E5, Ballot::Reject),
            (E6, Ballot::Reject),
        ],
    );
    assert_eq!(tally_votes(&p2, &electorate_six(&p2.id), &approved), ProposalStatus::Approved);
}

#[test]
fn abstain_counts_neither_side() {
    // 3 approve + 3 abstain：未达 4，reject=0 不否决 → voting
    let p = proposal_six(ProposalStatus::Voting);
    let el = electorate_six(&p.id);
    let vs = votes(
        &p.id,
        &[
            (PROPOSER, Ballot::Approve),
            (E2, Ballot::Approve),
            (E3, Ballot::Approve),
            (E4, Ballot::Abstain),
            (E5, Ballot::Abstain),
            (E6, Ballot::Abstain),
        ],
    );
    assert_eq!(tally_votes(&p, &el, &vs), ProposalStatus::Voting);

    // abstain 不阻止达线：4 approve + 2 abstain → approved
    let vs2 = votes(
        &p.id,
        &[
            (PROPOSER, Ballot::Approve),
            (E2, Ballot::Approve),
            (E3, Ballot::Approve),
            (E4, Ballot::Approve),
            (E5, Ballot::Abstain),
            (E6, Ballot::Abstain),
        ],
    );
    assert_eq!(tally_votes(&p, &el, &vs2), ProposalStatus::Approved);
}

#[test]
fn votes_from_outside_snapshot_ignored() {
    // 快照 6 人中仅 3 人 approve；快照外 OUTSIDER 的 approve 被忽略 → voting
    let p = proposal_six(ProposalStatus::Voting);
    let el = electorate_six(&p.id);
    let vs = votes(
        &p.id,
        &[
            (PROPOSER, Ballot::Approve),
            (E2, Ballot::Approve),
            (E3, Ballot::Approve),
            (OUTSIDER, Ballot::Approve),
        ],
    );
    assert_eq!(tally_votes(&p, &el, &vs), ProposalStatus::Voting);

    // 快照外 reject 同样被忽略：不产生数学否决
    let vs_reject = votes(
        &p.id,
        &[
            (PROPOSER, Ballot::Approve),
            (E2, Ballot::Approve),
            (E3, Ballot::Approve),
            (OUTSIDER, Ballot::Reject),
            (OUTSIDER, Ballot::Reject),
        ],
    );
    // 注：votes 表主键 (proposal_id, user_id)，重复快照仅演示忽略语义，
    // tally 按行数统计与否都在阈值外（reject 快照内 = 0）→ voting
    assert_eq!(tally_votes(&p, &el, &vs_reject), ProposalStatus::Voting);
}

#[test]
fn votes_from_other_proposal_ignored() {
    let p = proposal_six(ProposalStatus::Voting);
    let el = electorate_six(&p.id);
    let foreign = votes("p-other-proposal", &[(PROPOSER, Ballot::Approve), (E2, Ballot::Approve), (E3, Ballot::Approve), (E4, Ballot::Approve)]);
    assert_eq!(tally_votes(&p, &el, &foreign), ProposalStatus::Voting);
}

#[test]
fn vote_change_recounted_from_current_votes_state() {
    // §7.5 可改票：votes 存当前态，tally 以传入的当前票重算。
    // E2 把 approve 改成 reject：3 approve（未达 4）+ 1 reject（未否决）→ voting
    let p = proposal_six(ProposalStatus::Voting);
    let el = electorate_six(&p.id);
    let before = votes(
        &p.id,
        &[
            (PROPOSER, Ballot::Approve),
            (E2, Ballot::Approve),
            (E3, Ballot::Approve),
            (E4, Ballot::Approve),
        ],
    );
    assert_eq!(tally_votes(&p, &el, &before), ProposalStatus::Approved);

    let after = votes(
        &p.id,
        &[
            (PROPOSER, Ballot::Approve),
            (E2, Ballot::Reject), // 改票：一人一票，reject 覆盖旧 approve
            (E3, Ballot::Approve),
            (E4, Ballot::Approve),
        ],
    );
    assert_eq!(tally_votes(&p, &el, &after), ProposalStatus::Voting);
}

#[test]
fn tally_uses_frozen_fields_not_recomputed() {
    // 篡改冻结字段 electorate_size/threshold 会改变判定 ——
    // 本测试证明 tally 读取的是提案字段本身（创建时冻结值）。
    let mut p = proposal_six(ProposalStatus::Voting);
    p.electorate_size = 3; // 快照实际 6 人，字段被人为改动
    p.threshold = 2;
    let el = electorate_six(&p.id);
    let vs = votes(&p.id, &[(PROPOSER, Ballot::Approve), (E2, Ballot::Approve)]);
    // 按冻结字段：2 >= 2 → approved（若不读字段而重算 6 人 threshold=4 则 voting）
    assert_eq!(tally_votes(&p, &el, &vs), ProposalStatus::Approved);
}

// ---------------------------------------------------------------------------
// can_transition_proposal
// ---------------------------------------------------------------------------

#[test]
fn voting_can_go_approved_or_rejected_for_anyone() {
    assert!(can_transition_proposal(
        ProposalStatus::Voting,
        ProposalStatus::Approved,
        false
    ));
    assert!(can_transition_proposal(
        ProposalStatus::Voting,
        ProposalStatus::Rejected,
        false
    ));
}

#[test]
fn only_proposer_can_withdraw() {
    assert!(can_transition_proposal(
        ProposalStatus::Voting,
        ProposalStatus::Withdrawn,
        true
    ));
    assert!(!can_transition_proposal(
        ProposalStatus::Voting,
        ProposalStatus::Withdrawn,
        false
    ));
}

#[test]
fn terminal_states_cannot_transition() {
    for current in [
        ProposalStatus::Approved,
        ProposalStatus::Rejected,
        ProposalStatus::Withdrawn,
    ] {
        for target in [
            ProposalStatus::Voting,
            ProposalStatus::Approved,
            ProposalStatus::Rejected,
            ProposalStatus::Withdrawn,
        ] {
            for is_proposer in [true, false] {
                assert!(
                    !can_transition_proposal(
                        current.clone(),
                        target.clone(),
                        is_proposer,
                    ),
                    "terminal {:?} -> {:?} must be illegal",
                    current,
                    target
                );
            }
        }
    }
}

#[test]
fn voting_to_voting_is_not_a_transition() {
    assert!(!can_transition_proposal(
        ProposalStatus::Voting,
        ProposalStatus::Voting,
        true
    ));
}

// ---------------------------------------------------------------------------
// validate_vote
// ---------------------------------------------------------------------------

#[test]
fn validate_vote_ok_for_snapshot_member_during_voting() {
    let p = proposal_six(ProposalStatus::Voting);
    let el = electorate_six(&p.id);
    assert!(validate_vote(&p, &el, E3).is_ok());
    // 提案人自身也在快照内，可投票
    assert!(validate_vote(&p, &el, PROPOSER).is_ok());
}

#[test]
fn validate_vote_rejects_after_proposal_decided() {
    for status in [
        ProposalStatus::Approved,
        ProposalStatus::Rejected,
        ProposalStatus::Withdrawn,
    ] {
        let p = proposal_six(status.clone());
        let el = electorate_six(&p.id);
        let errs = validate_vote(&p, &el, E3).unwrap_err();
        assert!(err_field(&errs, "status"), "expected status error for {:?}", status);
    }
}

#[test]
fn validate_vote_rejects_voter_outside_snapshot() {
    let p = proposal_six(ProposalStatus::Voting);
    let el = electorate_six(&p.id);
    let errs = validate_vote(&p, &el, OUTSIDER).unwrap_err();
    assert!(err_field(&errs, "user_id"));
}

#[test]
fn validate_vote_rejects_snapshot_row_of_other_proposal() {
    let p = proposal_six(ProposalStatus::Voting);
    // 快照属于别的提案：对 p 而言 voter 不在快照内
    let el = electorate_six("p-some-other-proposal");
    let errs = validate_vote(&p, &el, E3).unwrap_err();
    assert!(err_field(&errs, "user_id"));
}

#[test]
fn validate_vote_collects_both_errors() {
    let p = proposal_six(ProposalStatus::Approved);
    let el = electorate_six(&p.id);
    let errs = validate_vote(&p, &el, OUTSIDER).unwrap_err();
    assert!(err_field(&errs, "status"));
    assert!(err_field(&errs, "user_id"));
    assert_eq!(errs.len(), 2);
}

// ---------------------------------------------------------------------------
// validate_proposal_mutation
// ---------------------------------------------------------------------------

#[test]
fn status_and_decided_at_may_change() {
    let old = proposal_six(ProposalStatus::Voting);
    let mut new = old.clone();
    new.status = ProposalStatus::Approved;
    new.decided_at = Some("2026-03-02T10:30:00Z".to_string());
    assert!(validate_proposal_mutation(&old, &new).is_ok());
}

#[test]
fn unchanged_proposal_is_ok() {
    let old = proposal_six(ProposalStatus::Voting);
    assert!(validate_proposal_mutation(&old, &old).is_ok());
}

#[test]
fn package_sha256_tampering_rejected() {
    // ADR-8：包内容变化必须新提案 —— sha256 不可改
    let old = proposal_six(ProposalStatus::Voting);
    let mut new = old.clone();
    new.package_sha256 =
        "0000000000000000000000000000000000000000000000000000000000000000"
            .to_string();
    let errs = validate_proposal_mutation(&old, &new).unwrap_err();
    assert!(err_field(&errs, "package_sha256"));
}

#[test]
fn frozen_count_fields_tampering_rejected() {
    let old = proposal_six(ProposalStatus::Voting);
    let mut new = old.clone();
    new.electorate_size = 5;
    new.threshold = 3;
    let errs = validate_proposal_mutation(&old, &new).unwrap_err();
    assert!(err_field(&errs, "electorate_size"));
    assert!(err_field(&errs, "threshold"));
}

#[test]
fn every_immutable_field_tampering_rejected() {
    let cases: Vec<(&str, fn(&mut UpdateProposal))> = vec![
        ("id", |p| p.id = "p-swapped-identity".to_string()),
        ("title", |p| p.title = "改了标题".to_string()),
        ("reason", |p| p.reason = "改了理由".to_string()),
        (
            "package_name",
            |p| p.package_name = "sched-core-3.1.1-x86_64.zip".to_string(),
        ),
        (
            "package_sha256",
            |p| p.package_sha256 = "ff".repeat(32),
        ),
        ("proposer_id", |p| p.proposer_id = E2.to_string()),
        ("electorate_size", |p| p.electorate_size = 99),
        ("threshold", |p| p.threshold = 1),
        (
            "created_at",
            |p| p.created_at = "2025-01-01T00:00:00Z".to_string(),
        ),
        ("schema_version", |p| p.schema_version = 2),
    ];
    for (field, mutate) in cases {
        let old = proposal_six(ProposalStatus::Voting);
        let mut new = old.clone();
        mutate(&mut new);
        let errs = validate_proposal_mutation(&old, &new)
            .expect_err("tampering must be rejected");
        assert!(
            err_field(&errs, field),
            "tampering with '{}' must be rejected",
            field
        );
    }
}
