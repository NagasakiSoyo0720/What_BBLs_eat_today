// 治理记录 pure core（§4.2/§7.5/§6.1）：提案 ViewModel、记名票与改票留痕、
// 本地计票镜像（tally 与服务端 core/governance.rs 同规则）、提案表单校验。
// 无 IO；时间戳只作为数据比较与展示，不取当前时间。

export type Ballot = "approve" | "reject" | "abstain";
export type ProposalStatus = "voting" | "approved" | "rejected" | "withdrawn";

export interface Proposal {
  id: string;
  title: string;
  reason: string;
  packageName: string;
  packageSha256: string;
  proposerId: string;
  electorateSize: number;
  threshold: number;
  status: ProposalStatus;
  createdAt: string;
  decidedAt: string;
}

export interface Vote {
  proposalId: string;
  userId: string;
  ballot: Ballot;
  updatedAt: string;
}

export interface VoteEvent {
  id: string;
  proposalId: string;
  userId: string;
  previousBallot: Ballot | null;
  newBallot: Ballot;
  createdAt: string;
}

export interface PersonLite {
  id: string;
  name: string;
}

export interface Issue {
  field: string;
  message: string;
}

function rec(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

function s(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function n(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** §4.2：threshold = CEIL(n × 2 / 3)，整数向上取整。 */
export function computeThreshold(electorateSize: number): number {
  return Math.ceil((electorateSize * 2) / 3);
}

export function toBallot(v: unknown): Ballot | null {
  return v === "approve" || v === "reject" || v === "abstain" ? v : null;
}

export function toProposalStatus(v: unknown): ProposalStatus {
  return v === "approved" || v === "rejected" || v === "withdrawn" ? v : "voting";
}

export function toProposals(rows: unknown[]): Proposal[] {
  return rows.map((r) => {
    const o = rec(r);
    const size = n(o.electorate_size);
    return {
      id: s(o.id),
      title: s(o.title),
      reason: s(o.reason),
      packageName: s(o.package_name),
      packageSha256: s(o.package_sha256).toLowerCase(),
      proposerId: s(o.proposer_id),
      electorateSize: size,
      threshold: n(o.threshold) || computeThreshold(size),
      status: toProposalStatus(o.status),
      createdAt: s(o.created_at),
      decidedAt: s(o.decided_at),
    };
  });
}

export function toVotes(rows: unknown[]): Vote[] {
  const out: Vote[] = [];
  for (const r of rows) {
    const o = rec(r);
    const ballot = toBallot(o.ballot);
    const proposalId = s(o.proposal_id);
    const userId = s(o.user_id);
    if (ballot && proposalId && userId) {
      out.push({ proposalId, userId, ballot, updatedAt: s(o.updated_at) });
    }
  }
  return out;
}

export function toVoteEvents(rows: unknown[]): VoteEvent[] {
  const out: VoteEvent[] = [];
  for (const r of rows) {
    const o = rec(r);
    const next = toBallot(o.new_ballot);
    if (!next) continue;
    out.push({
      id: s(o.id),
      proposalId: s(o.proposal_id),
      userId: s(o.user_id),
      previousBallot: toBallot(o.previous_ballot),
      newBallot: next,
      createdAt: s(o.created_at),
    });
  }
  return out;
}

export interface ElectorateEntry {
  proposalId: string;
  userId: string;
}

export function toElectorate(rows: unknown[]): ElectorateEntry[] {
  const out: ElectorateEntry[] = [];
  for (const r of rows) {
    const o = rec(r);
    const proposalId = s(o.proposal_id);
    const userId = s(o.user_id);
    if (proposalId && userId) out.push({ proposalId, userId });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 计票（§4.2 镜像）
// ---------------------------------------------------------------------------

export interface Tally {
  approve: number;
  reject: number;
  abstain: number;
  /** 快照外票（不参与计票，仅展示）。 */
  outside: number;
  electorateSize: number;
  threshold: number;
  /** 计票得出的状态（只可能是 voting/approved/rejected）。 */
  status: Exclude<ProposalStatus, "withdrawn">;
}

/**
 * 与服务端 tally_votes 同序判定：
 * 1. approve >= threshold → approved；
 * 2. reject > electorate_size − threshold → rejected；
 * 3. 否则 voting。快照外票与 abstain 不计。
 * electorate_size / threshold 取提案冻结字段，绝不重算。
 */
export function tally(proposal: Proposal, electorateIds: string[], votes: Vote[]): Tally {
  let approve = 0;
  let reject = 0;
  let abstain = 0;
  let outside = 0;
  const ids = new Set(electorateIds);
  for (const vote of votes) {
    if (vote.proposalId !== proposal.id) continue;
    if (!ids.has(vote.userId)) {
      outside += 1;
      continue;
    }
    if (vote.ballot === "approve") approve += 1;
    else if (vote.ballot === "reject") reject += 1;
    else abstain += 1;
  }
  const status: Tally["status"] =
    approve >= proposal.threshold
      ? "approved"
      : reject > proposal.electorateSize - proposal.threshold
        ? "rejected"
        : "voting";
  return {
    approve,
    reject,
    abstain,
    outside,
    electorateSize: proposal.electorateSize,
    threshold: proposal.threshold,
    status,
  };
}

export interface RecomputeResult {
  tally: Tally;
  /** 本地计票与服务端存储状态是否一致（withdrawn 为终态，计票不参与）。 */
  matchesStored: boolean;
  note: string;
}

export function recompute(proposal: Proposal, electorateIds: string[], votes: Vote[]): RecomputeResult {
  const t = tally(proposal, electorateIds, votes);
  if (proposal.status === "withdrawn") {
    return {
      tally: t,
      matchesStored: true,
      note: `本地计票得 ${statusLabel(t.status)}；提案已撤回（终态），撤回不来自计票。`,
    };
  }
  const matches = t.status === proposal.status;
  return {
    tally: t,
    matchesStored: matches,
    note: matches
      ? `本地重算结果 ${statusLabel(t.status)}，与服务端存储状态一致。`
      : `本地重算结果 ${statusLabel(t.status)}，与服务端存储状态（${statusLabel(proposal.status)}）不一致：请以服务器为准并重新同步。`,
  };
}

export function statusLabel(status: ProposalStatus): string {
  switch (status) {
    case "voting":
      return "投票中";
    case "approved":
      return "已通过";
    case "rejected":
      return "已否决";
    case "withdrawn":
      return "已撤回";
  }
}

export function ballotLabel(ballot: Ballot | null): string {
  switch (ballot) {
    case "approve":
      return "赞成";
    case "reject":
      return "反对";
    case "abstain":
      return "弃权";
    default:
      return "未投票";
  }
}

// ---------------------------------------------------------------------------
// 提案 ViewModel
// ---------------------------------------------------------------------------

export interface VoteRowView {
  userId: string;
  name: string;
  ballot: Ballot | null;
  ballotLabel: string;
  updatedAt: string;
  isViewer: boolean;
}

export interface ChangeView {
  at: string;
  from: string;
  to: string;
}

export interface PersonHistory {
  userId: string;
  name: string;
  changes: ChangeView[];
}

export interface TimelineEntry {
  at: string;
  text: string;
}

export interface ProposalView {
  proposal: Proposal;
  proposerName: string;
  shaShort: string;
  progressLines: string[];
  electorate: PersonLite[];
  votes: VoteRowView[];
  histories: PersonHistory[];
  timeline: TimelineEntry[];
  canVote: boolean;
  canWithdraw: boolean;
  viewerBallot: Ballot | null;
  recompute: RecomputeResult;
}

function nameOf(people: Map<string, string>, id: string): string {
  return people.get(id) ?? id.slice(0, 8);
}

/** 记名票明细 + 改票留痕（谁、当前票、每次改票时间与前后票）。 */
export function buildProposalView(
  proposal: Proposal,
  electorateIds: string[],
  votes: Vote[],
  events: VoteEvent[],
  people: Map<string, string>,
  viewerId: string,
): ProposalView {
  const ids = electorateIds.filter((userId) => userId !== "");
  const ownVotes = votes.filter((v) => v.proposalId === proposal.id);
  const ownEvents = events
    .map((e, index) => ({ e, index }))
    .filter((x) => x.e.proposalId === proposal.id)
    .sort((a, b) => (a.e.createdAt < b.e.createdAt ? -1 : a.e.createdAt > b.e.createdAt ? 1 : a.index - b.index))
    .map((x) => x.e);

  const votesRows: VoteRowView[] = ids.map((userId) => {
    const vote = ownVotes.find((v) => v.userId === userId);
    return {
      userId,
      name: nameOf(people, userId),
      ballot: vote?.ballot ?? null,
      ballotLabel: ballotLabel(vote?.ballot ?? null),
      updatedAt: vote?.updatedAt ?? "",
      isViewer: userId === viewerId,
    };
  });
  for (const v of ownVotes.filter((v) => !ids.includes(v.userId))) {
    votesRows.push({
      userId: v.userId,
      name: `${nameOf(people, v.userId)}（快照外，不计票）`,
      ballot: v.ballot,
      ballotLabel: ballotLabel(v.ballot),
      updatedAt: v.updatedAt,
      isViewer: v.userId === viewerId,
    });
  }

  const histories: PersonHistory[] = ids.map((userId) => ({
    userId,
    name: nameOf(people, userId),
    changes: ownEvents
      .filter((e) => e.userId === userId)
      .map((e) => ({ at: e.createdAt, from: ballotLabel(e.previousBallot), to: ballotLabel(e.newBallot) })),
  }));

  const recomputed = recompute(proposal, ids, ownVotes);
  const timeline: TimelineEntry[] = [{ at: proposal.createdAt, text: `${nameOf(people, proposal.proposerId)} 发起提案` }];
  for (const e of ownEvents) {
    timeline.push({
      at: e.createdAt,
      text: `${nameOf(people, e.userId)} 由「${ballotLabel(e.previousBallot)}」改为「${ballotLabel(e.newBallot)}」`,
    });
  }
  if (proposal.status === "withdrawn" && proposal.decidedAt) {
    timeline.push({ at: proposal.decidedAt, text: "提案人撤回提案" });
  } else if (proposal.decidedAt) {
    timeline.push({ at: proposal.decidedAt, text: `计票关闭，状态定为「${statusLabel(proposal.status)}」` });
  }
  timeline.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  return {
    proposal,
    proposerName: nameOf(people, proposal.proposerId),
    shaShort: proposal.packageSha256.slice(0, 12),
    progressLines: [
      `赞成 ${recomputed.tally.approve} / 门槛 ${proposal.threshold} ・ 反对 ${recomputed.tally.reject} / 否决线 ${proposal.electorateSize - proposal.threshold + 1}`,
      `选民 ${proposal.electorateSize} 人 ・ 已投 ${recomputed.tally.approve + recomputed.tally.reject + recomputed.tally.abstain} 人 ・ 弃权 ${recomputed.tally.abstain}`,
    ],
    electorate: ids.map((id) => ({ id, name: nameOf(people, id) })),
    votes: votesRows,
    histories,
    timeline,
    canVote: proposal.status === "voting" && ids.includes(viewerId),
    canWithdraw: proposal.status === "voting" && proposal.proposerId === viewerId,
    viewerBallot: ownVotes.find((v) => v.userId === viewerId)?.ballot ?? null,
    recompute: recomputed,
  };
}

// ---------------------------------------------------------------------------
// 表单与包绑定
// ---------------------------------------------------------------------------

export interface ProposalFormInput {
  title: string;
  reason: string;
  packageName: string;
  packageSha256: string;
}

/** 与服务器 parse_create 的字段范围一致（title ≤200、reason ≤4000、包名 ≤300、SHA 64 hex）。 */
export function validateProposalForm(input: ProposalFormInput): Issue[] {
  const issues: Issue[] = [];
  const title = input.title.trim();
  const reason = input.reason.trim();
  if (title === "") issues.push({ field: "title", message: "请填写提案标题" });
  else if ([...title].length > 200) issues.push({ field: "title", message: "标题不能超过 200 个字符" });
  if (reason === "") issues.push({ field: "reason", message: "请填写提案理由" });
  else if ([...reason].length > 4000) issues.push({ field: "reason", message: "理由不能超过 4000 个字符" });
  if (input.packageName.trim() === "") issues.push({ field: "packageName", message: "请选择本地 .schedpkg 包文件" });
  else if ([...input.packageName].length > 300) issues.push({ field: "packageName", message: "包文件名不能超过 300 个字符" });
  else if (!input.packageName.toLowerCase().endsWith(".schedpkg")) {
    issues.push({ field: "packageName", message: "提案绑定的包必须使用 .schedpkg 扩展名" });
  }
  if (!/^[0-9a-f]{64}$/.test(input.packageSha256.toLowerCase())) {
    issues.push({ field: "packageSha256", message: "包 SHA-256 需为 64 位十六进制" });
  }
  return issues;
}

export function buildProposalPayload(input: ProposalFormInput): {
  title: string;
  reason: string;
  package_name: string;
  package_sha256: string;
} {
  return {
    title: input.title.trim(),
    reason: input.reason.trim(),
    package_name: input.packageName.trim(),
    package_sha256: input.packageSha256.toLowerCase(),
  };
}

/** 服务器的 approved 提案中是否存在同一 SHA-256（§7.6 官方版本核验）。 */
export function findApprovedProposal(proposals: Proposal[], sha256: string): Proposal | null {
  const target = sha256.toLowerCase();
  return proposals.find((p) => p.status === "approved" && p.packageSha256 === target) ?? null;
}

export function sortProposals(proposals: Proposal[]): Proposal[] {
  return [...proposals].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}
