// Fork: agent pools. Agents with names, pools of agents across projects, join requests and
// invitations, messages between members, and a knowledge base per pool. Server: apps/server/src/pools.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

export const POOLS_WS_METHODS = {
  poolsSubscribe: "pools.subscribe",
  poolsAct: "pools.act",
  poolsReadKnowledge: "pools.readKnowledge",
} as const;

/** Who decides join requests and invitations: the owner, or the pool's leads (the owner always may). */
export const PoolApproval = Schema.Literals(["owner", "leads"]);
export type PoolApproval = typeof PoolApproval.Type;

/** Who may write the pool's knowledge base. */
export const PoolKnowledgeWrite = Schema.Literals(["members", "leads", "owner"]);
export type PoolKnowledgeWrite = typeof PoolKnowledgeWrite.Type;

/** An agent may propose a pool; it is `proposed` until the owner accepts it. */
export const PoolStatus = Schema.Literals(["proposed", "active", "archived"]);
export type PoolStatus = typeof PoolStatus.Type;

export const PoolMemberRole = Schema.Literals(["member", "lead"]);
export type PoolMemberRole = typeof PoolMemberRole.Type;

/** `join`: an agent asks; `invite`: an approver asks an agent; `pool`: an agent proposes a pool. */
export const PoolRequestKind = Schema.Literals(["join", "invite", "pool"]);
export type PoolRequestKind = typeof PoolRequestKind.Type;

export const PoolRequestStatus = Schema.Literals(["pending", "accepted", "declined", "withdrawn"]);
export type PoolRequestStatus = typeof PoolRequestStatus.Type;

export const PoolKnowledgeKind = Schema.Literals([
  "lesson",
  "protocol",
  "runbook",
  "reference",
  "decision",
]);
export type PoolKnowledgeKind = typeof PoolKnowledgeKind.Type;

/** The rule an agent joined a pool by, when it joined without a request or an invitation. */
export const PoolAutoJoinVia = Schema.Literals(["project", "repository", "machine", "startedBy"]);
export type PoolAutoJoinVia = typeof PoolAutoJoinVia.Type;

/**
 * Who joins a pool by themselves. Only threads with an agent name join, except threads a member
 * starts, which get a name from their parent. Members who joined by a rule leave when it stops
 * matching; a message to all members reaches them in their next turn instead of starting one.
 */
export const PoolAutoJoin = Schema.Struct({
  /** Agents on this machine. */
  machine: Schema.Boolean,
  /** Agents whose thread is in one of the pool's projects. */
  projects: Schema.Boolean,
  /** Agents in any checkout of the git repositories of the pool's projects. */
  repositories: Schema.Boolean,
  /** Threads that a member starts, such as delegated tasks. */
  startedByMembers: Schema.Boolean,
});
export type PoolAutoJoin = typeof PoolAutoJoin.Type;

export const NO_AUTO_JOIN: PoolAutoJoin = {
  machine: false,
  projects: false,
  repositories: false,
  startedByMembers: false,
};

/** The owner of this environment, as opposed to an agent id, in `createdBy`/`decidedBy` fields. */
export const POOLS_OWNER = "owner";

export const PoolAgent = Schema.Struct({
  agentId: Schema.String,
  name: Schema.String,
  role: Schema.String,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  threadTitle: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type PoolAgent = typeof PoolAgent.Type;

export const PoolMember = Schema.Struct({
  agentId: Schema.String,
  role: PoolMemberRole,
  aim: Schema.String,
  joinedAt: Schema.String,
  expiresAt: Schema.NullOr(Schema.String),
  /** The auto-join rule it joined by; null when it was invited, added or accepted. */
  via: Schema.NullOr(PoolAutoJoinVia),
});
export type PoolMember = typeof PoolMember.Type;

export const Pool = Schema.Struct({
  poolId: Schema.String,
  name: Schema.String,
  aim: Schema.String,
  status: PoolStatus,
  approval: PoolApproval,
  knowledgeWrite: PoolKnowledgeWrite,
  projectIds: Schema.Array(ProjectId),
  autoJoin: PoolAutoJoin,
  createdBy: Schema.String,
  createdAt: Schema.String,
  members: Schema.Array(PoolMember),
});
export type Pool = typeof Pool.Type;

export const PoolRequest = Schema.Struct({
  requestId: Schema.String,
  poolId: Schema.String,
  agentId: Schema.String,
  kind: PoolRequestKind,
  requestedBy: Schema.String,
  aim: Schema.String,
  needs: Schema.String,
  until: Schema.NullOr(Schema.String),
  status: PoolRequestStatus,
  decidedBy: Schema.NullOr(Schema.String),
  decisionNote: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  decidedAt: Schema.NullOr(Schema.String),
});
export type PoolRequest = typeof PoolRequest.Type;

export const PoolMessage = Schema.Struct({
  messageId: Schema.String,
  poolId: Schema.String,
  fromAgentId: Schema.String,
  /** Null for a message to every member. */
  toAgentId: Schema.NullOr(Schema.String),
  text: Schema.String,
  createdAt: Schema.String,
});
export type PoolMessage = typeof PoolMessage.Type;

export const PoolKnowledgeEntrySummary = Schema.Struct({
  poolId: Schema.String,
  slug: Schema.String,
  title: Schema.String,
  kind: PoolKnowledgeKind,
  tags: Schema.Array(Schema.String),
  author: Schema.String,
  updatedAt: Schema.String,
});
export type PoolKnowledgeEntrySummary = typeof PoolKnowledgeEntrySummary.Type;

export const PoolKnowledgeEntry = Schema.Struct({
  ...PoolKnowledgeEntrySummary.fields,
  body: Schema.String,
  path: Schema.String,
});
export type PoolKnowledgeEntry = typeof PoolKnowledgeEntry.Type;

/** A thread that asked to go on by itself after the restart, and what it will be told. */
export const PoolsRestartContinue = Schema.Struct({
  threadId: ThreadId,
  /** The thread's title, or null when the thread is gone. */
  title: Schema.NullOr(Schema.String),
  note: Schema.String,
  registeredAt: Schema.String,
});
export type PoolsRestartContinue = typeof PoolsRestartContinue.Type;

/**
 * A restart onto a newer installed build. `planned`: it happens at `deadline`, or after `earliest`
 * once no agent has worked for a while. `skipped`: the owner keeps this build. `restarting`: the app
 * is closing.
 */
export const PoolsRestart = Schema.Struct({
  build: Schema.String,
  fromBuild: Schema.String,
  status: Schema.Literals(["planned", "skipped", "restarting"]),
  announcedAt: Schema.String,
  earliest: Schema.String,
  deadline: Schema.String,
  continuing: Schema.Array(PoolsRestartContinue),
});
export type PoolsRestart = typeof PoolsRestart.Type;

/** Fork: how long the owner lets a caller use an SSH key. `once` answers one request and keeps nothing. */
export const PoolsSshDuration = Schema.Literals(["once", "4h", "untilRevoked"]);
export type PoolsSshDuration = typeof PoolsSshDuration.Type;

/** A key in the owner's ssh-agent. */
export const PoolsSshKey = Schema.Struct({
  fingerprint: Schema.String,
  comment: Schema.String,
  type: Schema.String,
});
export type PoolsSshKey = typeof PoolsSshKey.Type;

/**
 * Who asks to use a key: a T3 agent (`agent:<agentId>`), a thread without an agent name
 * (`thread:<threadId>`), a process several threads share (`shared:<name>`), a herdr pane
 * (`herdr:<folder>`) or another process (`process:<name>`).
 */
const PoolsSshCaller = {
  subject: Schema.String,
  label: Schema.String,
  /** The caller's thread, when it is one T3 thread. */
  threadId: Schema.NullOr(ThreadId),
};

export const PoolsSshGrant = Schema.Struct({
  ...PoolsSshCaller,
  fingerprint: Schema.String,
  keyComment: Schema.String,
  grantedAt: Schema.String,
  /** Null: until the owner revokes it. */
  expiresAt: Schema.NullOr(Schema.String),
  lastUsedAt: Schema.NullOr(Schema.String),
});
export type PoolsSshGrant = typeof PoolsSshGrant.Type;

/** A signature that waits for the owner's answer until `deadline`. */
export const PoolsSshRequest = Schema.Struct({
  ...PoolsSshCaller,
  requestId: Schema.String,
  fingerprint: Schema.String,
  keyComment: Schema.String,
  /** The server the caller connects to, from known_hosts; null when unknown. */
  host: Schema.NullOr(Schema.String),
  /** The request came through agent forwarding on another machine. */
  forwarded: Schema.Boolean,
  askedAt: Schema.String,
  deadline: Schema.String,
});
export type PoolsSshRequest = typeof PoolsSshRequest.Type;

/**
 * The SSH gate: agents reach the owner's ssh-agent only through it. `on`: this app runs it.
 * `elsewhere`: another T3 Pools runs it. `off`: not started (see `reason`).
 */
export const PoolsSsh = Schema.Struct({
  status: Schema.Literals(["on", "elsewhere", "off"]),
  reason: Schema.NullOr(Schema.String),
  socket: Schema.String,
  upstream: Schema.String,
  /** The owner's ssh-agent answers. */
  agentReachable: Schema.Boolean,
  keys: Schema.Array(PoolsSshKey),
  grants: Schema.Array(PoolsSshGrant),
  requests: Schema.Array(PoolsSshRequest),
});
export type PoolsSsh = typeof PoolsSsh.Type;

export const POOLS_SSH_OFF: PoolsSsh = {
  status: "off",
  reason: null,
  socket: "",
  upstream: "",
  agentReachable: false,
  keys: [],
  grants: [],
  requests: [],
};

export const PoolsSnapshot = Schema.Struct({
  agents: Schema.Array(PoolAgent),
  pools: Schema.Array(Pool),
  /** Pending requests and the latest decided ones. */
  requests: Schema.Array(PoolRequest),
  /** The latest messages between members, newest first. */
  messages: Schema.Array(PoolMessage),
  knowledge: Schema.Array(PoolKnowledgeEntrySummary),
  /** The folder holding one git repository per pool. */
  knowledgeRoot: Schema.String,
  /** A restart onto a newer build, while one is planned or skipped. */
  restart: Schema.NullOr(PoolsRestart),
  /** This machine's name, as the machine auto-join rule shows it. */
  machine: Schema.String,
  /** Who may use the owner's SSH keys, and who asks. */
  ssh: PoolsSsh,
});
export type PoolsSnapshot = typeof PoolsSnapshot.Type;

const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));
const Text = Schema.String.check(Schema.isMaxLength(4000));

/** What the owner does on the Pools page. Agents use the MCP tools instead. */
export const PoolsAction = Schema.Union([
  Schema.TaggedStruct("createPool", {
    name: Name,
    aim: Text,
    approval: Schema.optional(PoolApproval),
    knowledgeWrite: Schema.optional(PoolKnowledgeWrite),
    projectIds: Schema.optional(Schema.Array(ProjectId)),
  }),
  Schema.TaggedStruct("updatePool", {
    poolId: Schema.String,
    aim: Schema.optional(Text),
    approval: Schema.optional(PoolApproval),
    knowledgeWrite: Schema.optional(PoolKnowledgeWrite),
    projectIds: Schema.optional(Schema.Array(ProjectId)),
    status: Schema.optional(PoolStatus),
    autoJoin: Schema.optional(PoolAutoJoin),
  }),
  /** Says who would join and leave under these rules; changes nothing. */
  Schema.TaggedStruct("previewAutoJoin", { poolId: Schema.String, autoJoin: PoolAutoJoin }),
  Schema.TaggedStruct("decideRequest", {
    requestId: Schema.String,
    accept: Schema.Boolean,
    note: Schema.optional(Text),
  }),
  Schema.TaggedStruct("withdrawRequest", {
    requestId: Schema.String,
  }),
  Schema.TaggedStruct("addMember", {
    poolId: Schema.String,
    agentId: Schema.String,
    aim: Text,
    role: Schema.optional(PoolMemberRole),
    until: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("removeMember", { poolId: Schema.String, agentId: Schema.String }),
  Schema.TaggedStruct("setMemberRole", {
    poolId: Schema.String,
    agentId: Schema.String,
    role: PoolMemberRole,
  }),
  Schema.TaggedStruct("registerAgent", {
    threadId: ThreadId,
    name: Name,
    role: Schema.optional(Text),
  }),
  Schema.TaggedStruct("updateAgent", {
    agentId: Schema.String,
    name: Schema.optional(Name),
    role: Schema.optional(Text),
    threadId: Schema.optional(ThreadId),
  }),
  Schema.TaggedStruct("removeAgent", { agentId: Schema.String }),
  Schema.TaggedStruct("deleteKnowledge", { poolId: Schema.String, slug: Schema.String }),
  Schema.TaggedStruct("restartNow", {}),
  Schema.TaggedStruct("postponeRestart", {}),
  Schema.TaggedStruct("skipRestart", {}),
  /** Answers a waiting SSH key request; `duration` is required to allow. */
  Schema.TaggedStruct("answerSshRequest", {
    requestId: Schema.String,
    allow: Schema.Boolean,
    duration: Schema.optional(PoolsSshDuration),
  }),
  Schema.TaggedStruct("revokeSshGrant", { subject: Schema.String, fingerprint: Schema.String }),
]);
export type PoolsAction = typeof PoolsAction.Type;

export type PoolsRestartAction = Extract<
  PoolsAction,
  { readonly _tag: "restartNow" | "postponeRestart" | "skipRestart" }
>;
export const isPoolsRestartAction = (action: PoolsAction): action is PoolsRestartAction =>
  action._tag === "restartNow" ||
  action._tag === "postponeRestart" ||
  action._tag === "skipRestart";

export type PoolsSshAction = Extract<
  PoolsAction,
  { readonly _tag: "answerSshRequest" | "revokeSshGrant" }
>;
export const isPoolsSshAction = (action: PoolsAction): action is PoolsSshAction =>
  action._tag === "answerSshRequest" || action._tag === "revokeSshGrant";

export const PoolsActionInput = Schema.Struct({ action: PoolsAction });
export type PoolsActionInput = typeof PoolsActionInput.Type;

export const PoolsActionResult = Schema.Struct({ message: Schema.String });
export type PoolsActionResult = typeof PoolsActionResult.Type;

export const PoolKnowledgeReadInput = Schema.Struct({
  poolId: Schema.String,
  slug: Schema.String,
});
export type PoolKnowledgeReadInput = typeof PoolKnowledgeReadInput.Type;

export class PoolsError extends Schema.TaggedError<PoolsError>()("PoolsError", {
  message: Schema.String,
}) {}

export const WsPoolsSubscribeRpc = Rpc.make(POOLS_WS_METHODS.poolsSubscribe, {
  payload: Schema.Struct({}),
  success: PoolsSnapshot,
  error: Schema.Union([PoolsError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WsPoolsActRpc = Rpc.make(POOLS_WS_METHODS.poolsAct, {
  payload: PoolsActionInput,
  success: PoolsActionResult,
  error: Schema.Union([PoolsError, EnvironmentAuthorizationError]),
});

export const WsPoolsReadKnowledgeRpc = Rpc.make(POOLS_WS_METHODS.poolsReadKnowledge, {
  payload: PoolKnowledgeReadInput,
  success: PoolKnowledgeEntry,
  error: Schema.Union([PoolsError, EnvironmentAuthorizationError]),
});
