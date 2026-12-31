// Fork: agent pools. The Pools page reads one live snapshot per environment and changes it
// through `pools.act`; the server pushes a new snapshot after every change.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  POOLS_OWNER,
  type Pool,
  type PoolAgent,
  type PoolMember,
  type PoolMessage,
  type PoolRequest,
  type PoolsSnapshot,
  type PoolsSshGrant,
} from "@t3tools/contracts/pools";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import { filterSearchableThreads, threadTitleMatchesQuery } from "./threadSearch.ts";

export function createPoolsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const live = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:pools:live",
    tag: WS_METHODS.poolsSubscribe,
  });
  return {
    live,
    // Read again when an agent rewrites the entry, which the live snapshot's `updatedAt` says.
    knowledgeEntry: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:pools:knowledge-entry",
      tag: WS_METHODS.poolsReadKnowledge,
      refreshTrigger: ({ environmentId, input }) => {
        const snapshot = live({ environmentId, input: {} });
        return Atom.make(
          (get) =>
            AsyncResult.getOrElse(get(snapshot), () => null)?.knowledge.find(
              (entry) => entry.poolId === input.poolId && entry.slug === input.slug,
            )?.updatedAt,
        );
      },
    }),
    // One change at a time per environment, so a quick second click acts on the first's result.
    act: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pools:act",
      tag: WS_METHODS.poolsAct,
      scheduler: commandScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId }) => environmentId,
      },
    }),
  };
}

/** Requests waiting on the owner. Invitations wait on the invited agent instead. */
export function poolsOwnerQueue(snapshot: PoolsSnapshot): ReadonlyArray<PoolRequest> {
  return snapshot.requests.filter(
    (request) => request.status === "pending" && request.kind !== "invite",
  );
}

const RECENT_DECISIONS = 8;
const byNewest = (left: string, right: string) => right.localeCompare(left);

/** The Pools inbox: what the owner decides, invitations agents have not answered, recent decisions. */
export function poolsInbox(snapshot: PoolsSnapshot) {
  return {
    decide: [...poolsOwnerQueue(snapshot)].sort((left, right) =>
      byNewest(left.createdAt, right.createdAt),
    ),
    invites: snapshot.requests
      .filter((request) => request.status === "pending" && request.kind === "invite")
      .sort((left, right) => byNewest(left.createdAt, right.createdAt)),
    decided: snapshot.requests
      .filter((request) => request.status !== "pending" && request.decidedAt !== null)
      .sort((left, right) => byNewest(left.decidedAt ?? "", right.decidedAt ?? ""))
      .slice(0, RECENT_DECISIONS),
  };
}

const STATUS_ORDER: Record<Pool["status"], number> = { active: 0, proposed: 1, archived: 2 };

/** Active pools first, then proposed, then archived; by name within each. */
export function poolsSorted(snapshot: PoolsSnapshot): ReadonlyArray<Pool> {
  return [...snapshot.pools].sort(
    (left, right) =>
      STATUS_ORDER[left.status] - STATUS_ORDER[right.status] || left.name.localeCompare(right.name),
  );
}

export type PoolTimelineItem =
  | { readonly kind: "message"; readonly at: string; readonly message: PoolMessage }
  | { readonly kind: "joined"; readonly at: string; readonly member: PoolMember }
  | { readonly kind: "request"; readonly at: string; readonly request: PoolRequest };

/**
 * A pool's activity, newest first: messages, current members joining, and requests that did not
 * end in a membership (pending, declined or withdrawn), so every event shows once.
 */
export function poolsTimeline(
  snapshot: PoolsSnapshot,
  pool: Pool,
): ReadonlyArray<PoolTimelineItem> {
  const items: PoolTimelineItem[] = [
    ...snapshot.messages
      .filter((message) => message.poolId === pool.poolId)
      .map((message) => ({ kind: "message" as const, at: message.createdAt, message })),
    ...pool.members.map((member) => ({ kind: "joined" as const, at: member.joinedAt, member })),
    ...snapshot.requests
      .filter(
        (request) =>
          request.poolId === pool.poolId &&
          request.kind !== "pool" &&
          request.status !== "accepted",
      )
      .map((request) => ({
        kind: "request" as const,
        at: request.decidedAt ?? request.createdAt,
        request,
      })),
  ];
  return [...items].sort((left, right) => byNewest(left.at, right.at));
}

/** When anything last happened in a pool. */
export function poolsLastActivity(snapshot: PoolsSnapshot, pool: Pool): string {
  return poolsTimeline(snapshot, pool)[0]?.at ?? pool.createdAt;
}

/** Fork: the SSH grants that cover this thread, its agent's included. */
export function poolsSshGrantsForThread(
  snapshot: PoolsSnapshot,
  threadId: ThreadId,
): ReadonlyArray<PoolsSshGrant> {
  return snapshot.ssh.grants.filter((grant) => grant.threadId === threadId);
}

export function poolsAgentForThread(
  snapshot: PoolsSnapshot,
  threadId: ThreadId,
): PoolAgent | undefined {
  return snapshot.agents.find((agent) => agent.threadId === threadId);
}

/** An agent's name, `owner` for the owner's own records, else the raw id. */
export function poolsPartyName(snapshot: PoolsSnapshot, id: string, ownerName: string): string {
  if (id === POOLS_OWNER) return ownerName;
  return snapshot.agents.find((agent) => agent.agentId === id)?.name ?? id;
}

export function poolsPoolDetails(snapshot: PoolsSnapshot, pool: Pool) {
  const memberIds = new Set(pool.members.map((member) => member.agentId));
  return {
    invites: snapshot.requests.filter(
      (request) =>
        request.poolId === pool.poolId && request.kind === "invite" && request.status === "pending",
    ),
    messages: snapshot.messages.filter((message) => message.poolId === pool.poolId),
    knowledge: snapshot.knowledge.filter((entry) => entry.poolId === pool.poolId),
    addableAgents: snapshot.agents.filter((agent) => !memberIds.has(agent.agentId)),
  };
}

export function poolsAgentPoolNames(snapshot: PoolsSnapshot, agentId: string): string[] {
  return snapshot.pools
    .filter((pool) => pool.members.some((member) => member.agentId === agentId))
    .map((pool) => pool.name);
}

/** Threads of the environment that are not an agent yet, newest first. */
export function poolsThreadCandidates(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  target: {
    readonly environmentId: EnvironmentId;
    readonly agents: ReadonlyArray<PoolAgent>;
    readonly query: string;
    /** Shown for threads without a title; each client translates it. */
    readonly untitledTitle: string;
  },
): ReadonlyArray<{ readonly id: ThreadId; readonly title: string }> {
  const named = new Set(target.agents.map((agent) => agent.threadId));
  return filterSearchableThreads(threads)
    .filter(
      (thread) =>
        thread.environmentId === target.environmentId &&
        !named.has(thread.id) &&
        threadTitleMatchesQuery(thread.title, target.query),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .map((thread) => ({ id: thread.id, title: thread.title.trim() || target.untitledTitle }));
}
