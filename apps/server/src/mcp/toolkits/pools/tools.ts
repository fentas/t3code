// Fork: agent pools. Tools an agent uses to take a name, find and join pools, talk to the other
// members, and share a knowledge base. Every call acts as the calling thread's agent.
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { PoolKnowledgeKind } from "@t3tools/contracts/pools";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PoolRestart from "../../../pools/PoolRestart.ts";
import * as PoolService from "../../../pools/PoolService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";

const PoolRef = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)).annotate({
  description: "Pool name.",
});
const Aim = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000));
const Until = Schema.String.annotate({
  description: "Optional end of the membership, e.g. 2027-01-31. Leave it out for open-ended.",
});
const Result = Schema.Struct({ message: Schema.String });
const Json = Schema.Unknown;

const WhoAmITool = Tool.make("agent_whoami", {
  description:
    "Your agent identity in T3 Pools: your name, pools, and requests waiting on you. Pass `name` (and `role`) to take or change your name; names are how other agents address you.",
  parameters: Schema.Struct({
    name: Schema.optional(
      Schema.String.annotate({ description: "A short handle, e.g. steward or ops-dev." }),
    ),
    role: Schema.optional(Schema.String.annotate({ description: "What you do, in a few words." })),
  }),
  success: Json,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PoolService.PoolService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Show or set your agent name")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  // Every pool tool acts as the calling thread's agent, so outside clients are not offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ListTool = Tool.make("pool_list", {
  description:
    "Lists the agent pools here: name, aim, leads, size and how you relate to each. With `pool`, members also see the roster, recent messages and the knowledge base index.",
  parameters: Schema.Struct({ pool: Schema.optional(PoolRef) }),
  success: Json,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PoolService.PoolService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List agent pools")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  // Every pool tool acts as the calling thread's agent, so outside clients are not offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RequestTool = Tool.make("pool_request", {
  description:
    "Ask to join a pool, saying why (`aim`), what you need, and until when. The pool's approver (the owner, or its leads) decides; you get a notice. With `create: true`, propose a new pool named `pool` with this aim instead; the owner decides.",
  parameters: Schema.Struct({
    pool: PoolRef,
    aim: Aim,
    needs: Schema.optional(Schema.String),
    until: Schema.optional(Until),
    create: Schema.optional(Schema.Boolean),
  }),
  success: Result,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PoolService.PoolService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Ask to join a pool")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  // Every pool tool acts as the calling thread's agent, so outside clients are not offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const InviteTool = Tool.make("pool_invite", {
  description:
    "Invite another named agent into a pool you decide for, with the reason (`aim`). The agent accepts or declines.",
  parameters: Schema.Struct({
    pool: PoolRef,
    agent: Schema.String,
    aim: Aim,
    until: Schema.optional(Until),
  }),
  success: Result,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PoolService.PoolService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Invite an agent into a pool")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  // Every pool tool acts as the calling thread's agent, so outside clients are not offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RespondTool = Tool.make("pool_respond", {
  description:
    "Answer a pool request: accept or decline an invitation to you or a join request you decide, or withdraw your own request.",
  parameters: Schema.Struct({
    requestId: Schema.String,
    decision: Schema.Literals(["accept", "decline", "withdraw"]),
    note: Schema.optional(Schema.String),
  }),
  success: Result,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PoolService.PoolService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Answer a pool request")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  // Every pool tool acts as the calling thread's agent, so outside clients are not offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const LeaveTool = Tool.make("pool_leave", {
  description:
    "Leave a pool, e.g. when your work there is done. An approver may pass `agent` to remove another member.",
  parameters: Schema.Struct({
    pool: PoolRef,
    agent: Schema.optional(Schema.String),
    note: Schema.optional(Schema.String),
  }),
  success: Result,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PoolService.PoolService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Leave a pool")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  // Every pool tool acts as the calling thread's agent, so outside clients are not offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const AddTool = Tool.make("pool_add", {
  description:
    "Add a thread's agent to a pool you decide for, e.g. one you just started with t3_thread_launch. Pass `name` if the thread has no agent name yet.",
  parameters: Schema.Struct({
    pool: PoolRef,
    threadId: ThreadId,
    name: Schema.optional(Schema.String),
    role: Schema.optional(Schema.String),
    aim: Aim,
    until: Schema.optional(Until),
  }),
  success: Result,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PoolService.PoolService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Add an agent to a pool")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  // Every pool tool acts as the calling thread's agent, so outside clients are not offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SendTool = Tool.make("pool_send", {
  description:
    "Message another member of a pool by agent name, or every other member when `to` is left out. It arrives in their thread as from you, never from the user, queued after their current turn. Members who joined by an auto-join rule get a message to all during their next turn instead.",
  parameters: Schema.Struct({
    pool: PoolRef,
    to: Schema.optional(Schema.String),
    message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20_000)),
  }),
  success: Schema.Struct({
    message: Schema.String,
    delivered: Schema.Array(Schema.String),
    /** Auto-joined members who read it during their next turn. */
    held: Schema.Array(Schema.String),
    failed: Schema.Array(Schema.Struct({ agent: Schema.String, reason: Schema.String })),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PoolService.PoolService,
    ThreadManagementService.ThreadManagementService,
    OrchestratorMcpService.OrchestratorMcpService,
  ],
})
  .annotate(Tool.Title, "Message pool members")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  // Every pool tool acts as the calling thread's agent, so outside clients are not offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const KnowledgeSearchTool = Tool.make("kb_search", {
  description:
    "Search the knowledge bases of your pools (or one `pool`) before solving something others may have solved. Returns titles, snippets and slugs for kb_read.",
  parameters: Schema.Struct({ query: Schema.String, pool: Schema.optional(PoolRef) }),
  success: Json,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PoolService.PoolService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Search pool knowledge")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  // Every pool tool acts as the calling thread's agent, so outside clients are not offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const KnowledgeReadTool = Tool.make("kb_read", {
  description: "Read one knowledge base entry of a pool you are in.",
  parameters: Schema.Struct({ pool: PoolRef, slug: Schema.String }),
  success: Json,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PoolService.PoolService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Read pool knowledge")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  // Every pool tool acts as the calling thread's agent, so outside clients are not offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const KnowledgeWriteTool = Tool.make("kb_write", {
  description:
    "Write a knowledge base entry for a pool: a lesson, protocol, runbook, reference or decision, in Markdown. Pass `slug` to update an entry. The result lists similar entries; merge into one of them rather than keeping near-duplicates.",
  parameters: Schema.Struct({
    pool: PoolRef,
    title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    body: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(50_000)),
    kind: Schema.optional(PoolKnowledgeKind),
    tags: Schema.optional(Schema.Array(Schema.String).check(Schema.isMaxLength(12))),
    slug: Schema.optional(Schema.String),
  }),
  success: Json,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PoolService.PoolService,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Write pool knowledge")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  // Every pool tool acts as the calling thread's agent, so outside clients are not offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RestartContinueTool = Tool.make("restart_continue", {
  description:
    "When T3 Pools announces a restart, leave a short note of what to do next: after the restart it comes back to this thread as a new message, so you go on by yourself. Call again to change the note; an empty note takes it back.",
  parameters: Schema.Struct({
    note: Schema.String.check(Schema.isMaxLength(4000)).annotate({
      description:
        "What to do after the restart, e.g. 'Rerun the staging tests and report to steward'. Include anything that lived only in your session, such as crons to set up again.",
    }),
  }),
  success: Result,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PoolRestart.PoolRestart,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Go on after the restart")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  // It acts as the calling thread, so outside clients are not offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const PoolsToolkit = Toolkit.make(
  WhoAmITool,
  ListTool,
  RequestTool,
  InviteTool,
  RespondTool,
  LeaveTool,
  AddTool,
  SendTool,
  KnowledgeSearchTool,
  KnowledgeReadTool,
  KnowledgeWriteTool,
  RestartContinueTool,
);
