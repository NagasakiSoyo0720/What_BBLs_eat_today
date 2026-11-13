import { describe, expect, it } from "vitest";
import {
  ballotLabel,
  buildProposalPayload,
  buildProposalView,
  computeThreshold,
  findApprovedProposal,
  recompute,
  sortProposals,
  statusLabel,
  tally,
  toProposals,
  toVotes,
  toVoteEvents,
  validateProposalForm,
  type Proposal,
  type Vote,
  type VoteEvent,
} from "./core/governance";

function proposal(over: Partial<Proposal> = {}): Proposal {
  return {
    id: "p1",
    title: "课表核心 3.1.0",
    reason: "修复学期边界",
    packageName: "kernel-3.1.0.system.schedpkg",
    packageSha256: "ab".repeat(32),
    proposerId: "u1",
    electorateSize: 6,
    threshold: 4,
    status: "voting",
    createdAt: "2026-11-01T08:00:00Z",
    decidedAt: "",
    ...over,
  };
}

function vote(userId: string, ballot: Vote["ballot"], at = "2026-11-01T09:00:00Z"): Vote {
  return { proposalId: "p1", userId, ballot, updatedAt: at };
}

const ELECTORATE = ["u1", "u2", "u3", "u4", "u5", "u6"];
const PEOPLE = new Map([
  ["u1", "Alice"],
  ["u2", "Bob"],
  ["u3", "Carol"],
  ["u4", "Dave"],
  ["u5", "Eve"],
  ["u6", "Frank"],
]);

describe("threshold (§4.2)", () => {
  it("is CEIL(2n/3) for the toy electorate", () => {
    expect([1, 2, 3, 4, 5, 6].map(computeThreshold)).toEqual([1, 2, 2, 3, 4, 4]);
  });
});

describe("tally mirror (§4.2)", () => {
  it("approves as soon as approve count reaches the frozen threshold", () => {
    const t = tally(proposal(), ELECTORATE, [vote("u1", "approve"), vote("u2", "approve"), vote("u3", "approve"), vote("u4", "approve")]);
    expect(t).toMatchObject({ approve: 4, reject: 0, status: "approved" });
  });

  it("rejects only when reject exceeds electorate − threshold", () => {
    // n=6、threshold=4 → 否决线 reject > 2：2 票仍在投票，3 票即否决。
    const two = [vote("u1", "reject"), vote("u2", "reject")];
    expect(tally(proposal(), ELECTORATE, two).status).toBe("voting");
    expect(tally(proposal(), ELECTORATE, [...two, vote("u3", "reject")]).status).toBe("rejected");
  });

  it("ignores abstain, votes outside the snapshot and other proposals", () => {
    const votes: Vote[] = [
      vote("u1", "abstain"),
      vote("u2", "abstain"),
      vote("outsider", "approve"),
      { proposalId: "other", userId: "u3", ballot: "approve", updatedAt: "2026-11-01T09:00:00Z" },
    ];
    const t = tally(proposal(), ELECTORATE, votes);
    expect(t).toMatchObject({ approve: 0, reject: 0, abstain: 2, outside: 1, status: "voting" });
  });

  it("uses the frozen threshold instead of recomputing it", () => {
    // 快照 6 人但门槛被冻结为 3（例如历史提案）：以提案字段为准。
    const p = proposal({ threshold: 3 });
    const t = tally(p, ELECTORATE, [vote("u1", "approve"), vote("u2", "approve"), vote("u3", "approve")]);
    expect(t.threshold).toBe(3);
    expect(t.status).toBe("approved");
  });

  it("reports agreement with the stored status and flags mismatches", () => {
    const votes = [vote("u1", "approve"), vote("u2", "approve"), vote("u3", "approve"), vote("u4", "approve")];
    const ok = recompute(proposal({ status: "approved" }), ELECTORATE, votes);
    expect(ok.matchesStored).toBe(true);
    expect(ok.note).toContain("一致");

    const drift = recompute(proposal({ status: "voting" }), ELECTORATE, votes);
    expect(drift.matchesStored).toBe(false);

    const withdrawn = recompute(proposal({ status: "withdrawn", decidedAt: "2026-11-02T00:00:00Z" }), ELECTORATE, votes);
    expect(withdrawn.matchesStored).toBe(true);
    expect(withdrawn.note).toContain("撤回");
  });
});

describe("proposal view (§11.11)", () => {
  const votes: Vote[] = [
    { proposalId: "p1", userId: "u1", ballot: "approve", updatedAt: "2026-11-01T10:00:00Z" },
    { proposalId: "p1", userId: "u2", ballot: "abstain", updatedAt: "2026-11-01T11:00:00Z" },
  ];
  const events: VoteEvent[] = [
    { id: "e1", proposalId: "p1", userId: "u1", previousBallot: null, newBallot: "reject", createdAt: "2026-11-01T09:00:00Z" },
    { id: "e2", proposalId: "p1", userId: "u1", previousBallot: "reject", newBallot: "approve", createdAt: "2026-11-01T10:00:00Z" },
  ];

  it("lists every elector with their current ballot and change trail", () => {
    const view = buildProposalView(proposal(), ELECTORATE, votes, events, PEOPLE, "u2");
    expect(view.votes).toHaveLength(6);
    expect(view.votes[0]).toMatchObject({ name: "Alice", ballotLabel: "赞成" });
    expect(view.votes.find((v) => v.userId === "u3")!.ballotLabel).toBe("未投票");
    expect(view.canVote).toBe(true);
    expect(view.canWithdraw).toBe(false);
    expect(view.viewerBallot).toBe("abstain");

    const alice = view.histories.find((h) => h.userId === "u1")!;
    expect(alice.changes).toEqual([
      { at: "2026-11-01T09:00:00Z", from: "未投票", to: "反对" },
      { at: "2026-11-01T10:00:00Z", from: "反对", to: "赞成" },
    ]);

    // 撤回入口只对提案人且仅在投票期出现。
    expect(buildProposalView(proposal(), ELECTORATE, votes, events, PEOPLE, "u1").canWithdraw).toBe(true);
  });

  it("builds a chronological timeline including the decision", () => {
    const view = buildProposalView(
      proposal({ status: "approved", decidedAt: "2026-11-03T00:00:00Z" }),
      ELECTORATE,
      votes,
      events,
      PEOPLE,
      "u1",
    );
    expect(view.timeline.map((t) => t.at)).toEqual([
      "2026-11-01T08:00:00Z",
      "2026-11-01T09:00:00Z",
      "2026-11-01T10:00:00Z",
      "2026-11-03T00:00:00Z",
    ]);
    expect(view.timeline[3].text).toContain("已通过");
    // 终态后不再提供撤回入口。
    expect(view.canWithdraw).toBe(false);
  });

  it("shows votes outside the snapshot as ignored", () => {
    const extra: Vote[] = [{ proposalId: "p1", userId: "ghost", ballot: "approve", updatedAt: "2026-11-01T09:00:00Z" }];
    const view = buildProposalView(proposal(), ELECTORATE, extra, [], PEOPLE, "u1");
    expect(view.votes.some((v) => v.name.includes("快照外"))).toBe(true);
  });

  it("uses readable status and ballot labels", () => {
    expect(statusLabel("voting")).toBe("投票中");
    expect(statusLabel("rejected")).toBe("已否决");
    expect(ballotLabel(null)).toBe("未投票");
    expect(ballotLabel("abstain")).toBe("弃权");
  });
});

describe("proposal form and package binding", () => {
  const base = {
    title: "课表核心 3.1.0",
    reason: "修复学期边界",
    packageName: "kernel-3.1.0.system.schedpkg",
    packageSha256: "AB".repeat(32),
  };

  it("accepts a complete form and normalizes the digest", () => {
    expect(validateProposalForm(base)).toEqual([]);
    expect(buildProposalPayload(base).package_sha256).toBe("ab".repeat(32));
  });

  it("rejects missing fields, long text and bad package names", () => {
    expect(validateProposalForm({ ...base, title: " " }).map((i) => i.field)).toContain("title");
    expect(validateProposalForm({ ...base, reason: "r".repeat(4001) }).map((i) => i.field)).toContain("reason");
    expect(validateProposalForm({ ...base, packageName: "kernel.zip" }).map((i) => i.field)).toContain("packageName");
    expect(validateProposalForm({ ...base, packageSha256: "xyz" }).map((i) => i.field)).toContain("packageSha256");
  });

  it("finds the approved proposal bound to the same SHA-256", () => {
    const proposals = toProposals([
      { ...proposal(), package_sha256: "cd".repeat(32), status: "approved" },
      { ...proposal({ id: "p2" }), package_sha256: "ab".repeat(32), status: "approved" },
      { ...proposal({ id: "p3" }), package_sha256: "ef".repeat(32), status: "voting" },
    ]);
    expect(findApprovedProposal(proposals, "AB".repeat(32))?.id).toBe("p2");
    expect(findApprovedProposal(proposals, "ef".repeat(32))).toBeNull();
  });

  it("tolerates partial mirror rows", () => {
    const rows = toProposals([{ id: "p", electorate_size: 6 }]);
    expect(rows[0].threshold).toBe(4);
    expect(rows[0].status).toBe("voting");
    expect(toVotes([{ proposal_id: "p", user_id: "u", ballot: "nope" }])).toEqual([]);
    expect(toVoteEvents([{ id: "e", proposal_id: "p", user_id: "u", new_ballot: "approve" }])[0].previousBallot).toBeNull();
  });

  it("sorts proposals newest first", () => {
    const sorted = sortProposals([
      proposal({ id: "old", createdAt: "2026-01-01T00:00:00Z" }),
      proposal({ id: "new", createdAt: "2026-11-01T00:00:00Z" }),
    ]);
    expect(sorted.map((p) => p.id)).toEqual(["new", "old"]);
  });
});
