// Fork: agent pools.
import { NO_AUTO_JOIN, type PoolAutoJoin } from "@t3tools/contracts/pools";
import { describe, expect, it } from "vite-plus/test";

import {
  childName,
  exclusionKey,
  planChildNames,
  planMembership,
  repositoryKey,
  type AutoJoinInput,
  type AutoJoinThread,
} from "./autoJoinRules.ts";

const at = "2026-12-31T12:00:00.000Z";

const thread = (threadId: string, extra: Partial<AutoJoinThread> = {}): AutoJoinThread => ({
  threadId,
  projectId: null,
  title: "work",
  open: true,
  parentThreadId: null,
  startedByAgent: false,
  repository: null,
  ...extra,
});

const input = (
  rules: Partial<PoolAutoJoin>,
  threads: ReadonlyArray<AutoJoinThread>,
  extra: Partial<AutoJoinInput> = {},
): AutoJoinInput => ({
  pools: [
    {
      poolId: "pool",
      status: "active",
      projectIds: ["kubehz"],
      autoJoin: { ...NO_AUTO_JOIN, ...rules },
      members: [],
    },
  ],
  agents: threads.map((t) => ({
    agentId: `agent:${t.threadId}`,
    name: t.threadId,
    threadId: t.threadId,
  })),
  threads: new Map(threads.map((t) => [t.threadId, t])),
  projectRepositories: new Map([["kubehz", "github.com/kernpilot/kubehz"]]),
  excluded: new Set(),
  nowIso: at,
  ...extra,
});

describe("autoJoinRules", () => {
  it("compares SSH and HTTPS remotes of one repository", () => {
    expect(repositoryKey("git@github.com:kernpilot/kubehz.git")).toBe(
      "github.com/kernpilot/kubehz",
    );
    expect(repositoryKey("https://github.com/kernpilot/kubehz")).toBe(
      "github.com/kernpilot/kubehz",
    );
    expect(repositoryKey("ssh://git@gitea.local:2222/ops/kubehz.git\n")).toBe(
      "gitea.local/ops/kubehz",
    );
    expect(repositoryKey("")).toBeNull();
    expect(repositoryKey("not-a-remote")).toBeNull();
  });

  it("names a started thread after its parent, cut to 32 characters and numbered when taken", () => {
    expect(childName("ut-buddy", "deal_ref: eval oracles", new Set())).toBe(
      "ut-buddy-deal-ref-eval-oracles",
    );
    expect(childName("steward", "Rerun the very long staging test suite", new Set())).toBe(
      "steward-rerun-the-very-long-stag",
    );
    expect(childName("ops", "", new Set(["ops-task"]))).toBe("ops-task-2");
  });

  it("matches the project rule first, then the repository and the machine rules", () => {
    const threads = [
      thread("in-project", { projectId: "kubehz" }),
      thread("same-repo", { projectId: "fork", repository: "github.com/kernpilot/kubehz" }),
      thread("elsewhere", { projectId: "lani", repository: "github.com/fentas/lani" }),
    ];
    const byRepo = planMembership(input({ projects: true, repositories: true }, threads));
    expect(byRepo.join.map((change) => [change.agentId, change.via])).toEqual([
      ["agent:in-project", "project"],
      ["agent:same-repo", "repository"],
    ]);
    const byMachine = planMembership(input({ machine: true }, threads));
    expect(byMachine.join.map((change) => change.via)).toEqual(["machine", "machine", "machine"]);
  });

  it("keeps excluded agents out and lets invited members stay when no rule matches", () => {
    const threads = [thread("a", { projectId: "kubehz" }), thread("b", { projectId: "lani" })];
    const base = input({ projects: true }, threads, {
      excluded: new Set([exclusionKey("pool", "agent:a")]),
    });
    expect(planMembership(base).join).toEqual([]);
    const withMembers = input({ projects: true }, threads, {
      pools: [
        {
          ...base.pools[0]!,
          members: [
            { agentId: "agent:b", expiresAt: null, via: null },
            { agentId: "agent:a", expiresAt: null, via: "project" },
          ],
        },
      ],
      threads: new Map([
        ["a", { ...threads[0]!, open: false }],
        ["b", threads[1]!],
      ]),
    });
    expect(planMembership(withMembers)).toEqual({
      join: [],
      leave: [{ poolId: "pool", agentId: "agent:a" }],
    });
  });

  it("names and admits threads a member started, only while the parent is a member", () => {
    const parent = thread("steward");
    const started = thread("child", {
      parentThreadId: "steward",
      startedByAgent: true,
      title: "Eval oracles",
    });
    const forked = thread("fork", { parentThreadId: "steward", startedByAgent: false });
    const outside = input({ startedByMembers: true }, [parent]);
    expect(planChildNames(outside, [started, forked])).toEqual([]);
    const inside = input({ startedByMembers: true }, [parent], {
      pools: [
        {
          ...outside.pools[0]!,
          members: [{ agentId: "agent:steward", expiresAt: null, via: null }],
        },
      ],
    });
    expect(planChildNames(inside, [started, forked])).toEqual([
      { threadId: "child", name: "steward-eval-oracles", parent: "steward" },
    ]);
  });
});
