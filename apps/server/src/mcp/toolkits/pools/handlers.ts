// Fork: agent pools. Each handler acts as the calling thread's agent; pool_send delivers through
// t3_thread_send's service, so every message carries the sending thread and its own checks.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { PoolsError } from "@t3tools/contracts/pools";
import * as Effect from "effect/Effect";

import * as PoolRestart from "../../../pools/PoolRestart.ts";
import * as PoolService from "../../../pools/PoolService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import { PoolsToolkit } from "./tools.ts";

const toFailure = (error: PoolsError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

/** The calling thread, and the pool service, for a tool that acts as the caller. */
const asCaller = Effect.fn("PoolsTools.asCaller")(function* <A>(
  body: (
    caller: ThreadId,
    pools: PoolService.PoolService["Service"],
  ) => Effect.Effect<A, PoolsError>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const thread = yield* McpInvocationContext.requireThreadScope(scope, "T3 Pools");
  const pools = yield* PoolService.PoolService;
  return yield* body(thread.thread.threadId, pools).pipe(Effect.mapError(toFailure));
});

const message = (text: string) => ({ message: text });

const handlers = {
  agent_whoami: McpToolAccess.actsAsCaller((input) =>
    asCaller((caller, pools) =>
      pools.whoami(
        caller,
        input.name === undefined ? undefined : { name: input.name, role: input.role },
      ),
    ).pipe(
      Effect.map((who) =>
        who.agent === null
          ? {
              agent: null,
              hint: 'This thread has no agent name. Call agent_whoami { "name": "<handle>", "role": "<what you do>" } to take one, then pool_list.',
            }
          : who,
      ),
    ),
  ),
  pool_list: McpToolAccess.readsAsCaller((input) =>
    asCaller((caller, pools) => pools.listPools(caller, input.pool)).pipe(
      Effect.map((list) => ({ pools: list })),
    ),
  ),
  pool_request: McpToolAccess.actsAsCaller((input) =>
    asCaller((caller, pools) => pools.request(caller, input)).pipe(Effect.map(message)),
  ),
  pool_invite: McpToolAccess.actsAsCaller((input) =>
    asCaller((caller, pools) => pools.invite(caller, input)).pipe(Effect.map(message)),
  ),
  pool_respond: McpToolAccess.actsAsCaller((input) =>
    asCaller((caller, pools) => pools.respond(caller, input)).pipe(Effect.map(message)),
  ),
  pool_leave: McpToolAccess.actsAsCaller((input) =>
    asCaller((caller, pools) => pools.leave(caller, input)).pipe(Effect.map(message)),
  ),
  pool_add: McpToolAccess.actsAsCaller((input) =>
    asCaller((caller, pools) => pools.add(caller, input)).pipe(Effect.map(message)),
  ),
  // The targets are known only after reading the pool, so t3_thread_send's service checks each one.
  pool_send: McpToolAccess.writesThreads(
    () => [],
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const thread = yield* McpInvocationContext.requireThreadScope(scope, "T3 Pools");
        const pools = yield* PoolService.PoolService;
        const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
        const plan = yield* pools
          .planSend(thread.thread.threadId, input)
          .pipe(Effect.mapError(toFailure));
        const text = `${plan.header}\n\n${input.message}`;
        const results = yield* Effect.forEach(plan.targets, (target) =>
          orchestrator
            .sendToThread(scope, { threadId: target.threadId, message: text, mode: "queue" })
            .pipe(
              Effect.map(() => ({ target, reason: undefined })),
              Effect.catch((error) => Effect.succeed({ target, reason: error.message })),
            ),
        );
        const delivered = results
          .filter((result) => result.reason === undefined)
          .map((r) => r.target);
        const failed = results.flatMap((result) =>
          result.reason === undefined ? [] : [{ agent: result.target.name, reason: result.reason }],
        );
        yield* pools.recordSend(plan, delivered, input.message).pipe(Effect.mapError(toFailure));
        const sent =
          failed.length === 0
            ? `Sent to ${delivered.map((agent) => agent.name).join(", ") || "nobody awake"} in ${plan.pool}.`
            : `Sent to ${delivered.length} of ${plan.targets.length} members of ${plan.pool}.`;
        return {
          message:
            plan.held.length === 0
              ? sent
              : `${sent} ${plan.held.length} member(s) who joined by an auto-join rule read it during their next turn.`,
          delivered: delivered.map((agent) => agent.name),
          held: plan.held.map((agent) => agent.name),
          failed,
        };
      }),
  ),
  kb_search: McpToolAccess.readsAsCaller((input) =>
    asCaller((caller, pools) => pools.searchKnowledge(caller, input)).pipe(
      Effect.map((hits) => ({
        results: hits.map((hit) => ({
          pool: hit.poolName,
          slug: hit.slug,
          title: hit.title,
          kind: hit.kind,
          tags: hit.tags,
          author: hit.author,
          updatedAt: hit.updatedAt,
          snippet: hit.snippet,
        })),
      })),
    ),
  ),
  kb_read: McpToolAccess.readsAsCaller((input) =>
    asCaller((caller, pools) => pools.readKnowledgeAsAgent(caller, input)),
  ),
  kb_write: McpToolAccess.actsAsCaller((input) =>
    asCaller((caller, pools) => pools.writeKnowledge(caller, input)),
  ),
  // Any thread may leave a note, named agent or not: the restart ends every live session.
  restart_continue: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const thread = yield* McpInvocationContext.requireThreadScope(scope, "T3 Pools");
      const restart = yield* PoolRestart.PoolRestart;
      return yield* restart
        .registerContinue(thread.thread.threadId, input.note)
        .pipe(Effect.mapError(toFailure), Effect.map(message));
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof PoolsToolkit.tools>;

export const layer = McpToolAccess.toLayer(PoolsToolkit, handlers);
