// Fork: agent pools. Tells an agent who sent it a message: the sending thread as it is at delivery,
// its model and project, who started it, and its pool identity. Titles change; the id stays.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";

/** What the receiving agent reads about the thread that sent it a message. */
export interface SenderFacts {
  readonly title: string;
  readonly driver: string;
  readonly model: string;
  /** null when the sender works in the receiver's project. */
  readonly otherProject: string | null;
  readonly branch: string | null;
  /** `tools`: through T3's tools without a parent thread, so an agent elsewhere or the t3 CLI. */
  readonly startedBy: "user" | "imported" | "agent" | "tools" | "system";
  readonly parentThreadId: string | null;
  readonly userLastWroteAt: number | null;
  readonly archived: boolean;
  /** The receiver is the sender's child, so its final answer already goes back. */
  readonly isParent: boolean;
  readonly poolAgent: {
    readonly name: string;
    readonly role: string;
    readonly pools: ReadonlyArray<string>;
  } | null;
}

const DRIVER_LABELS: Record<string, string> = {
  claudeAgent: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  cursor: "Cursor",
  opencode: "OpenCode",
};

const STARTED_BY: Record<SenderFacts["startedBy"], string> = {
  user: "The user started it",
  imported: "It was imported from an earlier session of the user",
  agent: "An agent started it",
  tools: "An agent or the t3 CLI started it",
  system: "T3 Code started it",
};

const ago = (thenMs: number, nowMs: number) => {
  const minutes = Math.floor(Math.max(0, nowMs - thenMs) / 60_000);
  if (minutes < 1) return "less than a minute ago";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
};

/** The sentences added after "…sent this message, not the user." */
export function senderDetail(facts: SenderFacts | null, nowMs: number): string {
  if (facts === null) return "That thread no longer exists.";
  const driver = DRIVER_LABELS[facts.driver] ?? facts.driver;
  const where =
    facts.otherProject === null ? "your project" : `project ${JSON.stringify(facts.otherProject)}`;
  const branch = facts.branch === null ? "" : `, branch ${JSON.stringify(facts.branch)}`;
  const started =
    facts.parentThreadId !== null && facts.startedBy === "agent"
      ? `The agent in thread ${JSON.stringify(facts.parentThreadId)} started it`
      : STARTED_BY[facts.startedBy];
  const wrote =
    facts.userLastWroteAt === null
      ? "the user has not written in it"
      : `the user last wrote in it ${ago(facts.userLastWroteAt, nowMs)}`;
  const pool =
    facts.poolAgent === null
      ? ""
      : ` Its pool identity is ${JSON.stringify(facts.poolAgent.name)}${facts.poolAgent.role === "" ? "" : ` (${facts.poolAgent.role})`}${facts.poolAgent.pools.length === 0 ? "" : `, in ${facts.poolAgent.pools.map((name) => JSON.stringify(name)).join(", ")}`}.`;
  const reply = facts.isParent ? "" : " Reply with t3_thread_send to that thread id.";
  return [
    `Its title now is ${JSON.stringify(facts.title)}; titles can change, the id stays.`,
    `It runs ${driver} (${facts.model}) in ${where}${branch}${facts.archived ? ", and is archived" : ""}.`,
    `${started}; ${wrote}.${pool}`,
    `Read that thread with t3_thread_read to see its context and what the user asked it.${reply}`,
  ].join(" ");
}

type SenderFields = Pick<
  OrchestrationV2ConversationMessage,
  "createdBy" | "senderThreadId" | "linkedSender"
>;

/**
 * Details about the sending thread for an agent's message, or undefined when it has no sending
 * thread here. Without the production layer (tests, upstream graphs) it adds nothing.
 */
export class SenderNotes extends Context.Reference<{
  readonly detailFor: (
    message: Partial<SenderFields> & Pick<SenderFields, "createdBy">,
    receiverThreadId: ThreadId,
  ) => Effect.Effect<string | undefined>;
}>("t3/pools/SenderNotes", {
  defaultValue: () => ({ detailFor: () => Effect.undefined }),
}) {}

interface PoolIdentityRow {
  readonly name: string;
  readonly role: string;
  readonly pool: string | null;
  readonly poolStatus: string | null;
  readonly expiresAt: string | null;
}

/** The sending thread's pool name, role and active pools; null when it has no pool identity. */
export const poolIdentity = Effect.fn("PoolSenderNotes.poolIdentity")(
  function* (sql: SqlClient.SqlClient, threadId: ThreadId, nowMs: number) {
    const rows = yield* sql<PoolIdentityRow>`SELECT a.name AS name, a.role AS role,
        p.name AS pool, p.status AS "poolStatus", m.expires_at AS "expiresAt"
      FROM pool_agents a
      LEFT JOIN pool_members m ON m.agent_id = a.agent_id
      LEFT JOIN pools p ON p.pool_id = m.pool_id
      WHERE a.thread_id = ${threadId}`;
    const first = rows[0];
    if (first === undefined) return null;
    const pools = rows
      .flatMap((row) =>
        row.pool !== null &&
        row.poolStatus === "active" &&
        (row.expiresAt === null || Date.parse(row.expiresAt) > nowMs)
          ? [row.pool]
          : [],
      )
      .toSorted();
    return { name: first.name, role: first.role.trim(), pools };
  },
  // No pools.sqlite tables yet, or a locked database: leave the identity out.
  (effect) => effect.pipe(Effect.orElseSucceed(() => null)),
);

const make = Effect.fn("PoolSenderNotes.make")(function* (sql: SqlClient.SqlClient) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;

  const facts = Effect.fn("PoolSenderNotes.facts")(function* (
    senderThreadId: ThreadId,
    receiverThreadId: ThreadId,
    nowMs: number,
  ) {
    const sender = yield* projections.getThreadShell(senderThreadId);
    if (sender === null) return null;
    const receiver = yield* projections.getThreadShell(receiverThreadId);
    const otherProject =
      receiver !== null && receiver.projectId === sender.projectId
        ? null
        : Option.match(yield* projects.getShell(sender.projectId), {
            onNone: () => String(sender.projectId),
            onSome: (project) => project.title,
          });
    const lastWrote = sender.latestUserAuthoredMessageAt ?? null;
    return {
      title: sender.title,
      driver: String(sender.modelSelection.instanceId ?? sender.providerInstanceId),
      model: sender.modelSelection.model,
      otherProject,
      branch: sender.branch,
      startedBy:
        sender.createdBy === "user"
          ? "user"
          : sender.historyOrigin === "v1_import"
            ? "imported"
            : sender.createdBy === "system"
              ? "system"
              : sender.creationSource === "mcp" && sender.lineage.parentThreadId === null
                ? "tools"
                : "agent",
      parentThreadId: sender.lineage.parentThreadId,
      userLastWroteAt: lastWrote === null ? null : DateTime.toEpochMillis(lastWrote),
      archived: sender.archivedAt !== null,
      isParent: receiver?.lineage.parentThreadId === senderThreadId,
      poolAgent: yield* poolIdentity(sql, senderThreadId, nowMs),
    } satisfies SenderFacts;
  });

  return {
    detailFor: Effect.fn("PoolSenderNotes.detailFor")(
      function* (
        message: Partial<SenderFields> & Pick<SenderFields, "createdBy">,
        receiverThreadId: ThreadId,
      ) {
        if (
          message.createdBy !== "agent" ||
          message.senderThreadId === undefined ||
          message.linkedSender !== undefined
        )
          return undefined;
        const nowMs = yield* Clock.currentTimeMillis;
        const found = yield* facts(message.senderThreadId, receiverThreadId, nowMs);
        return senderDetail(found, nowMs);
      },
      // A slow or failed lookup never holds a message back; it keeps upstream's plain note.
      (effect) =>
        effect.pipe(
          Effect.timeoutOption("2 seconds"),
          Effect.map(Option.getOrUndefined),
          Effect.catchCause((cause) =>
            Effect.logWarning("sender details were not added", { cause }).pipe(
              Effect.as(undefined),
            ),
          ),
        ),
    ),
  };
});

/** Sender details from T3's projections, and pool identities over a `pools.sqlite` connection. */
export const layer = Layer.effect(
  SenderNotes,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const context = yield* Layer.build(
      NodeSqliteClient.layer({ filename: path.join(config.stateDir, "pools.sqlite") }),
    );
    return yield* make(Context.get(context, SqlClient.SqlClient));
  }),
);
