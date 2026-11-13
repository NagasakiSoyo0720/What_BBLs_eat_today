//! SPEC-3.0 §4.2 / ADR-8 —— 治理纯函数（计票、门槛、状态迁移、校验）。
//!
//! 无 IO、无平台 API、无时钟自取：`tally_votes` 是纯函数，
//! 任何人可用本地副本（proposal + 选民快照 + 当前票）重算验证（§4.2）。
//! `electorate_size` 与 `threshold` 均为提案创建时冻结值，
//! 本模块运行时**绝不重算替代**（`compute_threshold` 仅供创建路径使用）。
//!
//! 语义（ADR-8 / §7.5）：
//! - 选民 = 提案创建时快照的全体 active 用户；快照外的票一律忽略；
//! - approve_count >= threshold → Approved（达到即过）；
//! - reject_count > electorate_size − threshold → Rejected（数学否决）；
//! - 否则维持 Voting；abstain 不计入任何一方；
//! - 改票以 votes 当前态为准重算（votes 表存每人最新票，流水在 vote_events）。

use crate::types::{
    Ballot, ProposalElectorate, ProposalStatus, UpdateProposal, Vote,
};
use crate::validate::ValidationError;

// ---------------------------------------------------------------------------
// 门槛
// ---------------------------------------------------------------------------

/// threshold = CEIL(electorate_size × 2 / 3)，整数运算，创建时冻结（§4.2）。
///
/// n = 1..=6 → 1, 2, 2, 3, 4, 4（6 人 = 4 票，ADR-8）。
///
/// 向上取整以 `(2n + 2) / 3` 的截断除法实现
/// （对 n >= 0 与 `ceil(2n/3)` 恒等；`i64::div_ceil` 在本工具链尚不稳定）。
/// 契约上 electorate_size >= 1（validate.rs 的 OUT_OF_RANGE 强制），
/// 非正入参按同一公式返回，不做额外兜底。
pub fn compute_threshold(electorate_size: i64) -> i64 {
    (2 * electorate_size + 2) / 3
}

// ---------------------------------------------------------------------------
// 计票
// ---------------------------------------------------------------------------

/// 纯函数计票 tallyVotes(proposal, electorate, votes)（§4.2）。
///
/// 判定顺序（spec 原文）：
/// 1. `approve_count >= proposal.threshold` → [`ProposalStatus::Approved`]；
/// 2. 否则 `reject_count > proposal.electorate_size - proposal.threshold`
///    → [`ProposalStatus::Rejected`]（赞成在数学上不可能达线）；
/// 3. 否则 → [`ProposalStatus::Voting`]。
///
/// 规则：
/// - 只统计选民快照内成员的票，快照外的票忽略；
/// - [`Ballot::Abstain`] 不计入任何一方；
/// - 只统计 `proposal_id` 与本提案匹配且属于本提案选民快照的行
///   （快照与票按 `proposal_id` / `user_id` 匹配，天然防串票）；
/// - `electorate_size` 与 `threshold` 一律取提案创建时冻结字段，不重算。
pub fn tally_votes(
    proposal: &UpdateProposal,
    electorate: &[ProposalElectorate],
    votes: &[Vote],
) -> ProposalStatus {
    let electorate_ids: Vec<&str> = electorate
        .iter()
        .filter(|e| e.proposal_id == proposal.id)
        .map(|e| e.user_id.as_str())
        .collect();

    let mut approve_count: i64 = 0;
    let mut reject_count: i64 = 0;
    for vote in votes {
        if vote.proposal_id != proposal.id {
            continue;
        }
        // 快照外票忽略
        if !electorate_ids.iter().any(|u| *u == vote.user_id) {
            continue;
        }
        match vote.ballot {
            Ballot::Approve => approve_count += 1,
            Ballot::Reject => reject_count += 1,
            Ballot::Abstain => {}
        }
    }

    if approve_count >= proposal.threshold {
        ProposalStatus::Approved
    } else if reject_count > proposal.electorate_size - proposal.threshold {
        ProposalStatus::Rejected
    } else {
        ProposalStatus::Voting
    }
}

// ---------------------------------------------------------------------------
// 状态迁移
// ---------------------------------------------------------------------------

/// 提案状态迁移合法性判定（§7.5）。
///
/// - voting → approved / rejected：合法（计票结果驱动）；
/// - voting → withdrawn：仅提案人可撤回（`is_proposer == true`）；
/// - 终态（approved / rejected / withdrawn）不可再迁移；
/// - 其余目标（含 voting → voting 的同态"迁移"）一律 false。
pub fn can_transition_proposal(
    current: ProposalStatus,
    target: ProposalStatus,
    is_proposer: bool,
) -> bool {
    if current != ProposalStatus::Voting {
        // 终态不可再迁移
        return false;
    }
    match target {
        ProposalStatus::Approved | ProposalStatus::Rejected => true,
        ProposalStatus::Withdrawn => is_proposer,
        ProposalStatus::Voting => false,
    }
}

// ---------------------------------------------------------------------------
// 投票校验
// ---------------------------------------------------------------------------

/// 校验 `voter_id` 当前能否对提案投票。
///
/// - 提案必须处于 voting（终态后投票关闭）；
/// - 投票人必须在本提案的选民快照内（记名投票，仅 active 快照成员）。
///
/// 收集全部错误而非首错即停；code 稳定（CONSTRAINT_VIOLATION）。
pub fn validate_vote(
    proposal: &UpdateProposal,
    electorate: &[ProposalElectorate],
    voter_id: &str,
) -> Result<(), Vec<ValidationError>> {
    let mut errors: Vec<ValidationError> = Vec::new();

    if proposal.status != ProposalStatus::Voting {
        errors.push(ValidationError {
            field: "status".to_string(),
            code: "CONSTRAINT_VIOLATION".to_string(),
            message: "votes are only accepted while the proposal \
                      status is voting; this proposal's voting window \
                      is closed"
                .to_string(),
        });
    }

    let in_snapshot = electorate
        .iter()
        .any(|e| e.proposal_id == proposal.id && e.user_id == voter_id);
    if !in_snapshot {
        errors.push(ValidationError {
            field: "user_id".to_string(),
            code: "CONSTRAINT_VIOLATION".to_string(),
            message: "voter is not in the frozen electorate snapshot of \
                      this proposal"
                .to_string(),
        });
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

// ---------------------------------------------------------------------------
// 提案不可变性校验
// ---------------------------------------------------------------------------

/// 进入 voting 后，除 `status` 与 `decided_at` 外任何字段不可修改（§4.2）。
///
/// 逐字段比较 old 与 new；每处篡改产生一条错误。`id` 相同是题中之义，
/// 若 `id` 被改动同样拒绝（防止"换提案顶包"）。
pub fn validate_proposal_mutation(
    old: &UpdateProposal,
    new: &UpdateProposal,
) -> Result<(), Vec<ValidationError>> {
    /// (字段名, old 值, new 值)
    fn cmp_str(
        errors: &mut Vec<ValidationError>,
        field: &str,
        old_v: &str,
        new_v: &str,
    ) {
        if old_v != new_v {
            errors.push(immutable_error(field));
        }
    }
    fn cmp_i64(
        errors: &mut Vec<ValidationError>,
        field: &str,
        old_v: i64,
        new_v: i64,
    ) {
        if old_v != new_v {
            errors.push(immutable_error(field));
        }
    }

    let mut errors: Vec<ValidationError> = Vec::new();
    cmp_str(&mut errors, "id", &old.id, &new.id);
    cmp_str(&mut errors, "title", &old.title, &new.title);
    cmp_str(&mut errors, "reason", &old.reason, &new.reason);
    cmp_str(
        &mut errors,
        "package_name",
        &old.package_name,
        &new.package_name,
    );
    cmp_str(
        &mut errors,
        "package_sha256",
        &old.package_sha256,
        &new.package_sha256,
    );
    cmp_str(&mut errors, "proposer_id", &old.proposer_id, &new.proposer_id);
    cmp_i64(
        &mut errors,
        "electorate_size",
        old.electorate_size,
        new.electorate_size,
    );
    cmp_i64(&mut errors, "threshold", old.threshold, new.threshold);
    cmp_str(&mut errors, "created_at", &old.created_at, &new.created_at);
    cmp_i64(
        &mut errors,
        "schema_version",
        old.schema_version,
        new.schema_version,
    );

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

fn immutable_error(field: &str) -> ValidationError {
    ValidationError {
        field: field.to_string(),
        code: "CONSTRAINT_VIOLATION".to_string(),
        message: format!(
            "field '{}' is frozen once the proposal enters voting; only \
             status and decided_at may change",
            field
        ),
    }
}
