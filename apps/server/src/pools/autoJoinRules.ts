// Fork: agent pools. Pure auto-join rules: who joins or leaves a pool by its rules, the names that
// threads started by members get, and the git repository key that the repository rule compares.
import type { PoolAutoJoin, PoolAutoJoinVia, PoolMember } from "@t3tools/contracts/pools";

import { isActive } from "./poolRules.ts";

/** What the rules know about a thread. */
export interface AutoJoinThread {
  readonly threadId: string;
  readonly projectId: string | null;
  readonly title: string;
  /** Neither archived nor deleted. */
  readonly open: boolean;
  readonly parentThreadId: string | null;
  /** An agent started it (a delegated task or a subagent thread), not the user. */
  readonly startedByAgent: boolean;
  /** The git repository of its checkout; null when it has none. */
  readonly repository: string | null;
}

export interface AutoJoinPool {
  readonly poolId: string;
  readonly status: string;
  readonly projectIds: ReadonlyArray<string>;
  readonly autoJoin: PoolAutoJoin;
  readonly members: ReadonlyArray<Pick<PoolMember, "agentId" | "expiresAt" | "via">>;
}

export interface AutoJoinAgent {
  readonly agentId: string;
  readonly name: string;
  readonly threadId: string;
}

export interface AutoJoinInput {
  readonly pools: ReadonlyArray<AutoJoinPool>;
  readonly agents: ReadonlyArray<AutoJoinAgent>;
  readonly threads: ReadonlyMap<string, AutoJoinThread>;
  /** The git repository of each pool project that has one. */
  readonly projectRepositories: ReadonlyMap<string, string>;
  /** Pairs from `exclusionKey`: removed or left, so their rule does not add them back. */
  readonly excluded: ReadonlySet<string>;
  readonly nowIso: string;
}

export interface AutoJoinChange {
  readonly poolId: string;
  readonly agentId: string;
  readonly via: PoolAutoJoinVia;
}

export interface AutoJoinPlan {
  readonly join: ReadonlyArray<AutoJoinChange>;
  readonly leave: ReadonlyArray<{ readonly poolId: string; readonly agentId: string }>;
}

export const exclusionKey = (poolId: string, agentId: string): string => `${poolId} ${agentId}`;

export const hasAutoJoin = (rules: PoolAutoJoin): boolean =>
  rules.machine || rules.projects || rules.repositories || rules.startedByMembers;

const isActiveMemberOf = (pool: AutoJoinPool, agentId: string, nowIso: string) =>
  pool.members.some((member) => member.agentId === agentId && isActive(member, nowIso));

/** The first rule of `pool` that lets the agent of `threadId` in, or null. */
export const matchingRule = (
  input: AutoJoinInput,
  pool: AutoJoinPool,
  threadId: string,
): PoolAutoJoinVia | null => {
  if (pool.status !== "active") return null;
  const thread = input.threads.get(threadId);
  if (thread === undefined || !thread.open) return null;
  const rules = pool.autoJoin;
  if (rules.projects && thread.projectId !== null && pool.projectIds.includes(thread.projectId))
    return "project";
  if (
    rules.repositories &&
    thread.repository !== null &&
    pool.projectIds.some((id) => input.projectRepositories.get(id) === thread.repository)
  )
    return "repository";
  if (rules.machine) return "machine";
  if (rules.startedByMembers && thread.startedByAgent && thread.parentThreadId !== null) {
    const parent = input.agents.find((agent) => agent.threadId === thread.parentThreadId);
    if (parent !== undefined && isActiveMemberOf(pool, parent.agentId, input.nowIso))
      return "startedBy";
  }
  return null;
};

/**
 * Who joins and who leaves each pool under its rules. Agents outside join when a rule matches and
 * they were not excluded; members who joined by a rule leave when none matches any more. Members
 * who were invited, added or accepted never leave by a rule.
 */
export const planMembership = (input: AutoJoinInput): AutoJoinPlan => {
  const join: Array<AutoJoinChange> = [];
  const leave: Array<{ poolId: string; agentId: string }> = [];
  for (const pool of input.pools) {
    for (const agent of input.agents) {
      const member = pool.members.find(
        (candidate) => candidate.agentId === agent.agentId && isActive(candidate, input.nowIso),
      );
      const via = matchingRule(input, pool, agent.threadId);
      if (member === undefined) {
        if (via !== null && !input.excluded.has(exclusionKey(pool.poolId, agent.agentId)))
          join.push({ poolId: pool.poolId, agentId: agent.agentId, via });
      } else if (member.via !== null && via === null) {
        leave.push({ poolId: pool.poolId, agentId: agent.agentId });
      }
    }
  }
  return { join, leave };
};

const NAME_LENGTH = 32;
const trimDashes = (value: string) => value.replace(/^-+|-+$/gu, "");

/** `<parent>-<title>` as an agent name, cut to fit and numbered when taken. */
export const childName = (parent: string, title: string, taken: ReadonlySet<string>): string => {
  const slug = trimDashes(
    title
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/gu, "")
      .replace(/[^a-z0-9]+/gu, "-"),
  );
  const base = trimDashes(`${parent}-${slug === "" ? "task" : slug}`.slice(0, NAME_LENGTH));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${trimDashes(base.slice(0, NAME_LENGTH - suffix.length))}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
};

/**
 * Threads without an agent name that a member started, where one of the member's pools lets
 * such threads in: the name each gets. Its parent's name comes first, so it reads as theirs.
 */
export const planChildNames = (
  input: AutoJoinInput,
  candidates: ReadonlyArray<AutoJoinThread>,
): ReadonlyArray<{ readonly threadId: string; readonly name: string; readonly parent: string }> => {
  const taken = new Set(input.agents.map((agent) => agent.name));
  const named = new Set(input.agents.map((agent) => agent.threadId));
  const names: Array<{ threadId: string; name: string; parent: string }> = [];
  for (const thread of candidates) {
    if (named.has(thread.threadId) || !thread.open || !thread.startedByAgent) continue;
    const parent = input.agents.find((agent) => agent.threadId === thread.parentThreadId);
    if (parent === undefined) continue;
    const letsIn = input.pools.some(
      (pool) =>
        pool.status === "active" &&
        pool.autoJoin.startedByMembers &&
        isActiveMemberOf(pool, parent.agentId, input.nowIso),
    );
    if (!letsIn) continue;
    const name = childName(parent.name, thread.title, taken);
    taken.add(name);
    named.add(thread.threadId);
    names.push({ threadId: thread.threadId, name, parent: parent.name });
  }
  return names;
};

/**
 * A git remote as `host/owner/repo`, so SSH and HTTPS remotes of one repository compare equal.
 * Null for an empty or unreadable remote.
 */
export const repositoryKey = (remote: string): string | null => {
  let value = remote.trim().toLowerCase();
  if (value === "") return null;
  value = value.replace(/^[a-z+]+:\/\//u, "").replace(/^[^@/]+@/u, "");
  // scp-like `host:owner/repo`
  value = value.replace(/^([^/:]+):(?!\d+\/)/u, "$1/");
  value = value.replace(/^([^/:]+):\d+\//u, "$1/");
  value = value.replace(/\.git\/?$/u, "").replace(/\/+$/u, "");
  return value.includes("/") ? value : null;
};
