// Fork: agent pools. What the auto-join rules read from T3: a thread's project, parent and checkout,
// the git repository of a checkout, this machine's name, and which threads run a turn right now.
import * as NodeOS from "node:os";

import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProcessRunner from "../processRunner.ts";
import { repositoryKey, type AutoJoinThread } from "./autoJoinRules.ts";

export interface AutoJoinFacts {
  /** The given threads and the open threads they started. */
  readonly threads: ReadonlyArray<AutoJoinThread>;
  /** The git repository of each given project that has one. */
  readonly projectRepositories: ReadonlyMap<string, string>;
}

export class PoolAutoJoin extends Context.Service<
  PoolAutoJoin,
  {
    /** This machine's name. */
    readonly machine: string;
    readonly facts: (input: {
      readonly threadIds: ReadonlyArray<string>;
      readonly projectIds: ReadonlyArray<string>;
    }) => Effect.Effect<AutoJoinFacts>;
    /** Threads with a turn running now: a steered notice joins it instead of starting one. */
    readonly runningThreads: Effect.Effect<ReadonlyArray<ThreadId>>;
  }
>()("t3/pools/PoolAutoJoin") {}

/** A JSON array for SQLite's json_each. */
const jsonList = (values: ReadonlyArray<string>): string => JSON.stringify(values);

interface ThreadRow {
  readonly threadId: string;
  readonly projectId: string | null;
  readonly title: string | null;
  readonly open: number;
  readonly parentThreadId: string | null;
  readonly createdBy: string | null;
  readonly worktreePath: string | null;
  readonly workspaceRoot: string | null;
}

/** Reads T3's projection tables directly, read-only, like the restart check. */
export const layer = Layer.effect(
  PoolAutoJoin,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const runner = yield* ProcessRunner.ProcessRunner;
    // A checkout keeps its remote; ask git once per folder.
    const remotes = new Map<string, string | null>();

    const repositoryOf = Effect.fn("PoolAutoJoin.repositoryOf")(function* (folder: string) {
      const known = remotes.get(folder);
      if (known !== undefined) return known;
      const result = yield* runner
        .run({
          command: "git",
          args: ["-C", folder, "remote", "get-url", "origin"],
          timeout: "5 seconds",
        })
        .pipe(Effect.option);
      const key =
        result._tag === "Some" && result.value.code === 0
          ? repositoryKey(result.value.stdout)
          : null;
      remotes.set(folder, key);
      return key;
    });

    const facts = Effect.fn("PoolAutoJoin.facts")(
      function* (input: {
        readonly threadIds: ReadonlyArray<string>;
        readonly projectIds: ReadonlyArray<string>;
      }) {
        const ids = jsonList(input.threadIds);
        const rows = yield* sql<ThreadRow>`
          WITH thread AS (
            SELECT thread_id, project_id, title, archived_at, deleted_at,
              CASE WHEN json_valid(payload_json) THEN payload_json ELSE '{}' END AS payload
            FROM orchestration_v2_projection_threads
          )
          SELECT thread.thread_id AS "threadId", thread.project_id AS "projectId",
            thread.title AS "title",
            CASE WHEN thread.archived_at IS NULL AND thread.deleted_at IS NULL THEN 1 ELSE 0 END
              AS "open",
            json_extract(thread.payload, '$.lineage.parentThreadId') AS "parentThreadId",
            json_extract(thread.payload, '$.createdBy') AS "createdBy",
            json_extract(thread.payload, '$.worktreePath') AS "worktreePath",
            project.workspace_root AS "workspaceRoot"
          FROM thread
          LEFT JOIN projection_projects AS project ON project.project_id = thread.project_id
          WHERE thread.thread_id IN (SELECT value FROM json_each(${ids}))
            OR (json_extract(thread.payload, '$.lineage.parentThreadId')
                  IN (SELECT value FROM json_each(${ids}))
                AND thread.archived_at IS NULL AND thread.deleted_at IS NULL)
        `.pipe(NodeSqliteClient.readOnly);
        const threads = yield* Effect.forEach(rows, (row) =>
          Effect.map(
            (row.worktreePath ?? row.workspaceRoot)
              ? repositoryOf(row.worktreePath ?? row.workspaceRoot ?? "")
              : Effect.succeed(null),
            (repository): AutoJoinThread => ({
              threadId: row.threadId,
              projectId: row.projectId,
              title: row.title ?? "",
              open: row.open === 1,
              parentThreadId: row.parentThreadId,
              startedByAgent: row.createdBy === "agent",
              repository,
            }),
          ),
        );
        const projects = yield* sql<{ readonly projectId: string; readonly root: string }>`
          SELECT project_id AS "projectId", workspace_root AS "root" FROM projection_projects
          WHERE project_id IN (SELECT value FROM json_each(${jsonList(input.projectIds)}))
        `.pipe(NodeSqliteClient.readOnly);
        const projectRepositories = new Map<string, string>();
        for (const project of projects) {
          const repository = yield* repositoryOf(project.root);
          if (repository !== null) projectRepositories.set(project.projectId, repository);
        }
        return { threads, projectRepositories } satisfies AutoJoinFacts;
      },
      (effect) =>
        effect.pipe(
          Effect.catch((error) =>
            Effect.logWarning("T3 Pools could not read threads for auto-join", {
              message: error.message,
            }).pipe(Effect.as({ threads: [], projectRepositories: new Map() } as AutoJoinFacts)),
          ),
        ),
    );

    const runningThreads = sql<{ readonly threadId: string }>`
      SELECT DISTINCT thread_id AS "threadId" FROM orchestration_v2_projection_runs
      WHERE status = 'running'
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows.map((row) => ThreadId.make(row.threadId))),
      Effect.orElseSucceed((): ReadonlyArray<ThreadId> => []),
    );

    return PoolAutoJoin.of({ machine: NodeOS.hostname(), facts, runningThreads });
  }),
);
