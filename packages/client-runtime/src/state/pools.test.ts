// Fork: agent pools.
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  NO_AUTO_JOIN,
  POOLS_SSH_OFF,
  type Pool,
  type PoolRequest,
  type PoolsSnapshot,
} from "@t3tools/contracts/pools";
import { describe, expect, it } from "vite-plus/test";

import { poolsInbox, poolsTimeline } from "./pools.ts";

const pool: Pool = {
  poolId: "pool_ops",
  name: "ops",
  aim: "Run the ops agent work",
  status: "active",
  approval: "owner",
  knowledgeWrite: "members",
  projectIds: [],
  autoJoin: NO_AUTO_JOIN,
  createdBy: "owner",
  createdAt: "2026-12-29T10:00:00.000Z",
  members: [
    {
      agentId: "agent_steward",
      role: "lead",
      aim: "Plan",
      joinedAt: "2026-12-29T10:05:00.000Z",
      expiresAt: null,
      via: null,
    },
  ],
};

const request = (overrides: Partial<PoolRequest>): PoolRequest => ({
  requestId: "req",
  poolId: pool.poolId,
  agentId: "agent_codex",
  kind: "join",
  requestedBy: "agent_codex",
  aim: "Help",
  needs: "",
  until: null,
  status: "pending",
  decidedBy: null,
  decisionNote: null,
  createdAt: "2026-12-30T08:00:00.000Z",
  decidedAt: null,
  ...overrides,
});

const snapshot: PoolsSnapshot = {
  agents: [
    {
      agentId: "agent_steward",
      name: "steward",
      role: "",
      threadId: ThreadId.make("thread:steward"),
      projectId: null,
      threadTitle: null,
      createdAt: "2026-12-29T09:00:00.000Z",
    },
  ],
  pools: [pool],
  requests: [
    request({ requestId: "join" }),
    request({ requestId: "invite", kind: "invite", requestedBy: "agent_steward" }),
    request({
      requestId: "accepted",
      agentId: "agent_steward",
      status: "accepted",
      createdAt: "2026-12-29T10:01:00.000Z",
      decidedAt: "2026-12-29T10:05:00.000Z",
    }),
    request({
      requestId: "declined",
      status: "declined",
      createdAt: "2026-12-29T11:00:00.000Z",
      decidedAt: "2026-12-29T12:00:00.000Z",
    }),
  ],
  messages: [
    {
      messageId: "msg",
      poolId: pool.poolId,
      fromAgentId: "agent_steward",
      toAgentId: null,
      text: "Plan is ready",
      createdAt: "2026-12-30T09:00:00.000Z",
    },
  ],
  knowledge: [],
  knowledgeRoot: "/home/test/pools",
  restart: null,
  machine: "testbox",
  ssh: POOLS_SSH_OFF,
};

describe("pools", () => {
  it("splits the inbox into decisions for the owner, open invitations and past decisions", () => {
    const inbox = poolsInbox(snapshot);
    expect(inbox.decide.map((item) => item.requestId)).toEqual(["join"]);
    expect(inbox.invites.map((item) => item.requestId)).toEqual(["invite"]);
    expect(inbox.decided.map((item) => item.requestId)).toEqual(["declined", "accepted"]);
  });

  it("lists each pool event once, newest first, with an accepted join shown as the member joining", () => {
    expect(
      poolsTimeline(snapshot, pool).map((item) =>
        item.kind === "message"
          ? `message ${item.message.messageId}`
          : item.kind === "joined"
            ? `joined ${item.member.agentId}`
            : `request ${item.request.requestId}`,
      ),
    ).toEqual([
      "message msg",
      "request join",
      "request invite",
      "request declined",
      "joined agent_steward",
    ]);
  });
});
