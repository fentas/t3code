// Fork: agent pools. Restarts T3 Pools onto a newer installed build. The launcher exports the build
// the app started from (T3_POOLS_BUILD); the nightly job writes the installed one (built-from). When
// they differ, live agent sessions hear when the app restarts and may leave a note (restart_continue)
// that comes back to their thread as a new turn afterwards.
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PoolsError,
  type PoolsRestart,
  type PoolsRestartAction,
  type PoolsRestartContinue,
} from "@t3tools/contracts/pools";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as KeepAwake from "../background/KeepAwake.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { forkParked } from "../serverActivation.ts";
import { PoolThreads } from "./PoolThreads.ts";

/** How long agents have between the notice and the restart. */
export const RESTART_WINDOW_MS = 15 * 60_000;
/** The restart comes sooner once no agent has worked this long, but never before `earliest`. */
const IDLE_BEFORE_RESTART_MS = 3 * 60_000;
/** What "Postpone" on the Pools page adds. */
export const POSTPONE_MS = 60 * 60_000;
/** A restart that has not happened after this long is tried again. */
const RESTART_RETRY_MS = 5 * 60_000;
const TICK = "20 seconds";

type Plan = Omit<PoolsRestart, "continuing">;

export interface RestartFacts {
  /** The build this app started from. */
  readonly running: string;
  /** The build installed now; null when the file cannot be read. */
  readonly installed: string | null;
  /** The app runs the previous build on purpose (`t3-pools --previous`). */
  readonly rollback: boolean;
  readonly plan: Plan | null;
  readonly now: number;
  /** Since when no agent has worked; null while one does. */
  readonly idleSince: number | null;
}

export type RestartStep =
  | { readonly _tag: "wait" }
  | { readonly _tag: "announce"; readonly build: string }
  | { readonly _tag: "retarget"; readonly build: string }
  | { readonly _tag: "restart" }
  /** The app now runs the planned build. */
  | { readonly _tag: "done" }
  /** The plan no longer applies: the build was rolled back or the app runs the old one on purpose. */
  | { readonly _tag: "calledOff" };

const WAIT: RestartStep = { _tag: "wait" };

/** What the restart check does next; pure, so the rules are tested without an app to restart. */
export const nextRestartStep = (facts: RestartFacts): RestartStep => {
  const { plan, now } = facts;
  if (plan !== null && plan.build === facts.running) return { _tag: "done" };
  const newer =
    !facts.rollback && facts.installed !== null && facts.installed !== facts.running
      ? facts.installed
      : null;
  if (plan === null) return newer === null ? WAIT : { _tag: "announce", build: newer };
  if (newer === null) return { _tag: "calledOff" };
  if (newer !== plan.build) {
    // A skipped build stays skipped; a build after it is news again.
    return plan.status === "skipped"
      ? { _tag: "announce", build: newer }
      : { _tag: "retarget", build: newer };
  }
  if (plan.status === "skipped") return WAIT;
  const deadline = Date.parse(plan.deadline);
  if (plan.status === "restarting") {
    return now - deadline >= RESTART_RETRY_MS ? { _tag: "restart" } : WAIT;
  }
  if (now >= deadline) return { _tag: "restart" };
  const idleLongEnough =
    facts.idleSince !== null && now - facts.idleSince >= IDLE_BEFORE_RESTART_MS;
  return idleLongEnough && now >= Date.parse(plan.earliest) ? { _tag: "restart" } : WAIT;
};

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
/** Local wall-clock time, as the person at this machine reads it. */
const clockTime = (iso: string) =>
  DateTime.formatLocal(DateTime.makeUnsafe(iso), {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
const shortBuild = (build: string) => build.slice(0, 7);

/** What every live session reads when a restart is planned. */
export const announceText = (plan: Plan) =>
  [
    `[T3 Pools] T3 Pools restarts on a new build (${shortBuild(plan.build)}) at ${clockTime(plan.deadline)} at the latest,`,
    `sooner when no agent has worked for ${IDLE_BEFORE_RESTART_MS / 60_000} minutes.`,
    "Your session ends then; this thread and its history stay.",
    "Finish or pause at a safe point.",
    "To go on by yourself after the restart, call restart_continue with a short note of what to do next.",
    "Things that live only in your session, such as crons, end too: put them in the note.",
    "Without a note you wait until someone writes to you.",
  ].join(" ");

const continueText = (outcome: "done" | "calledOff", build: string, note: string) =>
  outcome === "done"
    ? `[T3 Pools] T3 Pools restarted on build ${shortBuild(build)}. Before the restart you asked to go on with:\n\n${note}`
    : `[T3 Pools] The restart is off; T3 Pools keeps running. You asked to go on with:\n\n${note}`;

const fail = (message: string) => new PoolsError({ message });
const isPoolsError = Schema.is(PoolsError);

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS pool_restart (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    build TEXT NOT NULL,
    from_build TEXT NOT NULL,
    status TEXT NOT NULL,
    announced_at TEXT NOT NULL,
    earliest TEXT NOT NULL,
    deadline TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS pool_restart_continue (
    thread_id TEXT PRIMARY KEY,
    note TEXT NOT NULL,
    registered_at TEXT NOT NULL
  )`,
];

export class PoolRestart extends Context.Service<
  PoolRestart,
  {
    /** The plan and who goes on after it; null when no restart is planned. */
    readonly current: Effect.Effect<PoolsRestart | null, PoolsError>;
    /** Publishes after every change, for the Pools page. */
    readonly changes: PubSub.PubSub<void>;
    /** The owner's restart actions from the Pools page. */
    readonly act: (action: PoolsRestartAction) => Effect.Effect<string, PoolsError>;
    /** A thread's note to go on with after the restart; null takes it back. */
    readonly registerContinue: (
      threadId: ThreadId,
      note: string | null,
    ) => Effect.Effect<string, PoolsError>;
    readonly plan: Effect.Effect<Plan | null, PoolsError>;
    readonly announce: (build: string, fromBuild: string) => Effect.Effect<Plan, PoolsError>;
    readonly retarget: (build: string) => Effect.Effect<void, PoolsError>;
    readonly markRestarting: Effect.Effect<void, PoolsError>;
    /** Back to planned, `delayMs` from now, after a restart that could not start. */
    readonly replan: (delayMs: number) => Effect.Effect<void, PoolsError>;
    /** Ends the plan and sends every note back to its thread. */
    readonly finish: (outcome: "done" | "calledOff") => Effect.Effect<number, PoolsError>;
  }
>()("t3/pools/PoolRestart") {}

export const make = Effect.fn("PoolRestart.make")(function* (sql: SqlClient.SqlClient) {
  const threads = yield* PoolThreads;
  const changes = yield* PubSub.sliding<void>(1);
  const changed = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  for (const statement of SCHEMA) yield* sql.unsafe(statement).pipe(Effect.orDie);

  const db = <A, E, R>(effect: Effect.Effect<A, E, R>, what: string) =>
    effect.pipe(
      Effect.mapError((cause) => (isPoolsError(cause) ? cause : fail(`Could not ${what}.`))),
    );

  const plan = db(
    sql<Plan>`SELECT build, from_build AS "fromBuild", status, announced_at AS "announcedAt",
        earliest, deadline FROM pool_restart WHERE id = 1`.pipe(
      Effect.map((rows) => rows[0] ?? null),
    ),
    "read the restart plan",
  );
  const continuing = sql<{
    readonly threadId: string;
    readonly note: string;
    readonly registeredAt: string;
  }>`
      SELECT thread_id AS "threadId", note, registered_at AS "registeredAt"
      FROM pool_restart_continue ORDER BY registered_at`;

  const current = Effect.gen(function* () {
    const found = yield* plan;
    if (found === null) return null;
    const rows = yield* db(continuing, "read the restart notes");
    const list = yield* Effect.forEach(rows, (row) =>
      threads.describe(ThreadId.make(row.threadId)).pipe(
        Effect.map((thread): PoolsRestartContinue => ({
          threadId: ThreadId.make(row.threadId),
          title: thread?.title ?? null,
          note: row.note,
          registeredAt: row.registeredAt,
        })),
      ),
    );
    return { ...found, continuing: list } satisfies PoolsRestart;
  });

  const requirePlan = Effect.gen(function* () {
    const found = yield* plan;
    if (found === null) return yield* fail("No restart is planned.");
    return found;
  });

  const setTimes = (status: Plan["status"], earliest: number, deadline: number) =>
    db(
      sql`UPDATE pool_restart SET status = ${status}, earliest = ${iso(earliest)},
          deadline = ${iso(deadline)} WHERE id = 1`,
      "change the restart plan",
    );

  const finish = Effect.fn("PoolRestart.finish")(function* (outcome: "done" | "calledOff") {
    const found = yield* plan;
    const notes = yield* db(continuing, "read the restart notes");
    yield* db(
      sql.withTransaction(
        Effect.all([sql`DELETE FROM pool_restart_continue`, sql`DELETE FROM pool_restart`]),
      ),
      "end the restart plan",
    );
    yield* Effect.forEach(
      notes,
      (row) =>
        threads.notify(
          ThreadId.make(row.threadId),
          continueText(outcome, found?.build ?? "", row.note),
          "auto",
        ),
      { discard: true },
    );
    yield* changed;
    return notes.length;
  });

  const act = Effect.fn("PoolRestart.act")(function* (action: PoolsRestartAction) {
    const found = yield* requirePlan;
    const now = yield* Clock.currentTimeMillis;
    switch (action._tag) {
      case "restartNow": {
        // A skipped build may still be taken: the restart check runs it on its next pass.
        if (found.status === "restarting") return yield* fail("T3 Pools is restarting already.");
        yield* setTimes("planned", now, now);
        yield* changed;
        return "T3 Pools restarts within a minute.";
      }
      case "postponeRestart": {
        if (found.status !== "planned") return yield* fail("T3 Pools is restarting already.");
        const earliest = now + POSTPONE_MS;
        yield* setTimes("planned", earliest, earliest + RESTART_WINDOW_MS);
        yield* changed;
        return `The restart waits until ${clockTime(iso(earliest))} at least.`;
      }
      case "skipRestart": {
        if (found.status === "restarting") return yield* fail("T3 Pools is restarting already.");
        // The skipped plan stays, so the same build is not announced again.
        const notes = yield* db(continuing, "read the restart notes");
        yield* db(
          sql.withTransaction(
            Effect.all([
              sql`DELETE FROM pool_restart_continue`,
              sql`UPDATE pool_restart SET status = 'skipped' WHERE id = 1`,
            ]),
          ),
          "skip the restart",
        );
        yield* Effect.forEach(
          notes,
          (row) =>
            threads.notify(
              ThreadId.make(row.threadId),
              continueText("calledOff", found.build, row.note),
              "auto",
            ),
          { discard: true },
        );
        yield* changed;
        return "T3 Pools stays on this build until a newer one is installed.";
      }
    }
  });

  const registerContinue = Effect.fn("PoolRestart.registerContinue")(function* (
    threadId: ThreadId,
    note: string | null,
  ) {
    const found = yield* requirePlan;
    if (found.status === "skipped") return yield* fail("No restart is planned.");
    const text = note?.trim() ?? "";
    if (text === "") {
      yield* db(
        sql`DELETE FROM pool_restart_continue WHERE thread_id = ${threadId}`,
        "take back the note",
      );
      yield* changed;
      return "Your note is gone; after the restart you wait until someone writes to you.";
    }
    const at = iso(yield* Clock.currentTimeMillis);
    yield* db(
      sql`INSERT INTO pool_restart_continue (thread_id, note, registered_at)
          VALUES (${threadId}, ${text}, ${at})
          ON CONFLICT (thread_id) DO UPDATE SET note = excluded.note, registered_at = excluded.registered_at`,
      "keep the note",
    );
    yield* changed;
    return `Noted. After the restart (at ${clockTime(found.deadline)} at the latest), T3 Pools sends you this note as a new message.`;
  });

  const announce = Effect.fn("PoolRestart.announce")(function* (build: string, fromBuild: string) {
    const now = yield* Clock.currentTimeMillis;
    const next: Plan = {
      build,
      fromBuild,
      status: "planned",
      announcedAt: iso(now),
      earliest: iso(now + IDLE_BEFORE_RESTART_MS),
      deadline: iso(now + RESTART_WINDOW_MS),
    };
    yield* db(
      sql.withTransaction(
        Effect.all([
          sql`DELETE FROM pool_restart_continue`,
          sql`INSERT INTO pool_restart (id, build, from_build, status, announced_at, earliest, deadline)
              VALUES (1, ${next.build}, ${next.fromBuild}, ${next.status}, ${next.announcedAt},
                ${next.earliest}, ${next.deadline})
              ON CONFLICT (id) DO UPDATE SET build = excluded.build, from_build = excluded.from_build,
                status = excluded.status, announced_at = excluded.announced_at,
                earliest = excluded.earliest, deadline = excluded.deadline`,
        ]),
      ),
      "plan the restart",
    );
    yield* changed;
    return next;
  });

  const retarget = Effect.fn("PoolRestart.retarget")(function* (build: string) {
    yield* db(
      sql`UPDATE pool_restart SET build = ${build} WHERE id = 1`,
      "change the restart plan",
    );
    yield* changed;
  });

  const replan = Effect.fn("PoolRestart.replan")(function* (delayMs: number) {
    const now = yield* Clock.currentTimeMillis;
    yield* setTimes("planned", now + delayMs, now + delayMs);
    yield* changed;
  });

  return PoolRestart.of({
    current,
    changes,
    act,
    registerContinue,
    plan,
    announce,
    retarget,
    markRestarting: Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      yield* setTimes("restarting", now, now);
      yield* changed;
    }),
    replan,
    finish,
  });
});

/** The plan lives in `pools.sqlite`, over a connection of its own. */
export const layer = Layer.effect(
  PoolRestart,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const context = yield* Layer.build(
      NodeSqliteClient.layer({ filename: path.join(config.stateDir, "pools.sqlite") }),
    );
    return yield* make(Context.get(context, SqlClient.SqlClient));
  }),
);

/** Threads whose provider session is alive: a restart ends those sessions. */
const liveSessionThreads = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly threadId: string }>`
    SELECT DISTINCT session.thread_id AS "threadId"
    FROM orchestration_v2_projection_provider_sessions AS session
    JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = session.thread_id
    WHERE session.status NOT IN ('stopped', 'error')
      AND thread.deleted_at IS NULL AND thread.archived_at IS NULL
  `.pipe(NodeSqliteClient.readOnly);
  return rows.map((row) => ThreadId.make(row.threadId));
});

/**
 * The restart check: every few seconds, compare the running build with the installed one, and plan,
 * announce, run and finish the restart. Off unless the fork's launcher started the app.
 */
export const layerDaemon = Layer.effectDiscard(
  Effect.gen(function* () {
    const running = yield* Config.String("T3_POOLS_BUILD").pipe(Effect.option);
    const appImage = yield* Config.String("APPIMAGE").pipe(Effect.option);
    const launcher = yield* Config.String("T3_POOLS_LAUNCHER").pipe(Effect.option);
    if (Option.isNone(running) || Option.isNone(appImage) || Option.isNone(launcher)) {
      yield* Effect.logInfo("T3 Pools restart check is off: the app was not started by t3-pools.");
      return;
    }
    const restart = yield* PoolRestart;
    const threads = yield* PoolThreads;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const runner = yield* ProcessRunner.ProcessRunner;
    const sql = yield* SqlClient.SqlClient;
    const builtFrom = path.join(path.dirname(appImage.value), "built-from");
    const rollback = appImage.value.endsWith(".prev");

    const desktopNotice = (title: string, body: string) =>
      runner
        .run({
          command: "notify-send",
          args: ["--app-name=T3 Pools", title, body],
          timeout: "10 seconds",
        })
        .pipe(Effect.ignore);

    const startRestart = Effect.gen(function* () {
      yield* restart.markRestarting;
      const now = yield* Clock.currentTimeMillis;
      // Its own user unit, so it outlives the app it closes.
      const result = yield* runner
        .run({
          command: "systemd-run",
          args: [
            "--user",
            "--collect",
            "--quiet",
            `--unit=t3-pools-restart-${now}`,
            "--",
            launcher.value,
            "--restart-app",
            String(process.pid),
          ],
          timeout: "30 seconds",
        })
        .pipe(Effect.option);
      if (Option.isSome(result) && result.value.code === 0) return;
      yield* Effect.logWarning("T3 Pools could not start its restart", {
        stderr: Option.match(result, { onNone: () => "", onSome: (output) => output.stderr }),
      });
      yield* restart.replan(POSTPONE_MS);
      yield* desktopNotice(
        "T3 Pools could not restart",
        "A new build is installed. Close and open T3 Pools to use it; the next try is in an hour.",
      );
    });

    let idleSince: number | null = null;
    const tick = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const busy = yield* KeepAwake.hasProviderWork.pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.orElseSucceed(() => true),
      );
      idleSince = busy ? null : (idleSince ?? now);
      const installed = yield* fs.readFileString(builtFrom).pipe(
        Effect.map((text) => text.trim() || null),
        Effect.orElseSucceed(() => null),
      );
      const step = nextRestartStep({
        running: running.value,
        installed,
        rollback,
        plan: yield* restart.plan,
        now,
        idleSince,
      });
      switch (step._tag) {
        case "wait":
          return;
        case "announce": {
          const planned = yield* restart.announce(step.build, running.value);
          const sessions = yield* liveSessionThreads.pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.orElseSucceed((): ReadonlyArray<ThreadId> => []),
          );
          yield* Effect.forEach(
            sessions,
            (threadId) => threads.notify(threadId, announceText(planned), "steer"),
            { discard: true },
          );
          yield* Effect.logInfo("T3 Pools restart planned", {
            build: planned.build,
            deadline: planned.deadline,
            sessions: sessions.length,
          });
          yield* desktopNotice(
            `T3 Pools restarts at ${clockTime(planned.deadline)}`,
            `A new build is installed. ${sessions.length} live agent session(s) were told. Restart now, postpone or skip it on the Pools page.`,
          );
          return;
        }
        case "retarget":
          return yield* restart.retarget(step.build);
        case "restart":
          return yield* startRestart;
        case "done":
        case "calledOff": {
          const sent = yield* restart.finish(step._tag);
          yield* Effect.logInfo("T3 Pools restart finished", { outcome: step._tag, notes: sent });
          return;
        }
      }
    });

    yield* tick.pipe(
      Effect.catchCause((cause) => Effect.logWarning("T3 Pools restart check failed", { cause })),
      Effect.andThen(Effect.sleep(TICK)),
      Effect.forever,
      forkParked,
    );
  }),
);
