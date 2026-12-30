// Fork: agent pools.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as PoolRestart from "./PoolRestart.ts";
import { type PoolNoticeMode, PoolThreads } from "./PoolThreads.ts";

const MINUTE = 60_000;
const T0 = Date.parse("2026-12-30T04:40:00.000Z");
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const plan = (
  overrides: Partial<NonNullable<PoolRestart.RestartFacts["plan"]>> = {},
): NonNullable<PoolRestart.RestartFacts["plan"]> => ({
  build: "new",
  fromBuild: "old",
  status: "planned",
  announcedAt: iso(T0),
  earliest: iso(T0 + 3 * MINUTE),
  deadline: iso(T0 + 15 * MINUTE),
  ...overrides,
});

const facts = (overrides: Partial<PoolRestart.RestartFacts> = {}): PoolRestart.RestartFacts => ({
  running: "old",
  installed: "new",
  rollback: false,
  plan: null,
  now: T0,
  idleSince: null,
  ...overrides,
});

describe("nextRestartStep", () => {
  it("announces a newer installed build once", () => {
    assert.deepStrictEqual(PoolRestart.nextRestartStep(facts()), {
      _tag: "announce",
      build: "new",
    });
    assert.deepStrictEqual(PoolRestart.nextRestartStep(facts({ installed: "old" })), {
      _tag: "wait",
    });
    assert.deepStrictEqual(PoolRestart.nextRestartStep(facts({ installed: null })), {
      _tag: "wait",
    });
    assert.deepStrictEqual(PoolRestart.nextRestartStep(facts({ plan: plan() })), {
      _tag: "wait",
    });
  });

  it("never restarts an app that runs the previous build on purpose", () => {
    assert.deepStrictEqual(PoolRestart.nextRestartStep(facts({ rollback: true })), {
      _tag: "wait",
    });
    assert.deepStrictEqual(PoolRestart.nextRestartStep(facts({ rollback: true, plan: plan() })), {
      _tag: "calledOff",
    });
  });

  it("restarts at the deadline, or sooner once agents were idle long enough", () => {
    const busy = facts({ plan: plan(), now: T0 + 10 * MINUTE });
    assert.deepStrictEqual(PoolRestart.nextRestartStep(busy), { _tag: "wait" });
    const idleTooShort = facts({ ...busy, idleSince: T0 + 8 * MINUTE });
    assert.deepStrictEqual(PoolRestart.nextRestartStep(idleTooShort), { _tag: "wait" });
    const idle = facts({ ...busy, idleSince: T0 + 6 * MINUTE });
    assert.deepStrictEqual(PoolRestart.nextRestartStep(idle), { _tag: "restart" });
    // Idle all along still waits for `earliest`, so the notices have time to start their turns.
    const tooEarly = facts({ plan: plan(), now: T0 + 2 * MINUTE, idleSince: T0 - 60 * MINUTE });
    assert.deepStrictEqual(PoolRestart.nextRestartStep(tooEarly), { _tag: "wait" });
    const deadline = facts({ plan: plan(), now: T0 + 15 * MINUTE });
    assert.deepStrictEqual(PoolRestart.nextRestartStep(deadline), { _tag: "restart" });
  });

  it("finishes once the app runs the planned build", () => {
    assert.deepStrictEqual(
      PoolRestart.nextRestartStep(facts({ running: "new", plan: plan({ status: "restarting" }) })),
      { _tag: "done" },
    );
  });

  it("keeps a skipped build skipped, but announces the next one", () => {
    const skipped = plan({ status: "skipped" });
    assert.deepStrictEqual(PoolRestart.nextRestartStep(facts({ plan: skipped })), {
      _tag: "wait",
    });
    assert.deepStrictEqual(
      PoolRestart.nextRestartStep(facts({ plan: skipped, installed: "newer" })),
      { _tag: "announce", build: "newer" },
    );
    assert.deepStrictEqual(
      PoolRestart.nextRestartStep(facts({ plan: plan(), installed: "newer" })),
      { _tag: "retarget", build: "newer" },
    );
  });

  it("tries a restart again when the app is still up long after it began", () => {
    const restarting = plan({ status: "restarting", deadline: iso(T0) });
    assert.deepStrictEqual(
      PoolRestart.nextRestartStep(facts({ plan: restarting, now: T0 + MINUTE })),
      { _tag: "wait" },
    );
    assert.deepStrictEqual(
      PoolRestart.nextRestartStep(facts({ plan: restarting, now: T0 + 5 * MINUTE })),
      { _tag: "restart" },
    );
  });
});

interface Notice {
  readonly to: ThreadId;
  readonly text: string;
  readonly mode: PoolNoticeMode | undefined;
}

const setup = Effect.gen(function* () {
  const notices = yield* Ref.make<ReadonlyArray<Notice>>([]);
  const database = yield* Layer.build(NodeSqliteClient.layer({ filename: ":memory:" }));
  const threads = PoolThreads.of({
    describe: (threadId) =>
      Effect.succeed({ title: `title of ${threadId}`, projectId: ProjectId.make("project:x") }),
    notify: (to, text, mode) => Ref.update(notices, (all) => [...all, { to, text, mode }]),
  });
  const restart = yield* PoolRestart.make(Context.get(database, SqlClient.SqlClient)).pipe(
    Effect.provideService(PoolThreads, threads),
  );
  return { restart, notices: Ref.get(notices) };
});

const ops = ThreadId.make("thread:ops");
const buddy = ThreadId.make("thread:buddy");

describe("PoolRestart", () => {
  it.effect("keeps notes and sends them back after the restart", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const { restart, notices } = yield* setup;
      const refused = yield* restart.registerContinue(ops, "rerun the tests").pipe(Effect.flip);
      assert.strictEqual(refused.message, "No restart is planned.");

      const planned = yield* restart.announce("abcdef123", "0000000");
      assert.strictEqual(planned.deadline, iso(T0 + PoolRestart.RESTART_WINDOW_MS));
      assert.include(PoolRestart.announceText(planned), "restart_continue");

      yield* restart.registerContinue(ops, "rerun the tests");
      yield* restart.registerContinue(buddy, "answer Jan");
      yield* restart.registerContinue(buddy, "  ");
      const current = yield* restart.current;
      assert.deepStrictEqual(
        current?.continuing.map((entry) => [entry.threadId, entry.note, entry.title]),
        [[ops, "rerun the tests", `title of ${ops}`]],
      );

      yield* restart.act({ _tag: "postponeRestart" });
      const postponed = yield* restart.plan;
      assert.strictEqual(postponed?.earliest, iso(T0 + PoolRestart.POSTPONE_MS));

      yield* restart.act({ _tag: "restartNow" });
      assert.strictEqual((yield* restart.plan)?.deadline, iso(T0));

      yield* restart.markRestarting;
      const sent = yield* restart.finish("done");
      assert.strictEqual(sent, 1);
      const [notice] = yield* notices;
      assert.strictEqual(notice?.to, ops);
      assert.strictEqual(notice?.mode, "auto");
      assert.include(notice?.text ?? "", "restarted on build abcdef1");
      assert.include(notice?.text ?? "", "rerun the tests");
      assert.isNull(yield* restart.current);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a skipped restart releases the notes at once and stays skipped", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(T0);
      const { restart, notices } = yield* setup;
      yield* restart.announce("abcdef123", "0000000");
      yield* restart.registerContinue(ops, "finish the migration");
      const message = yield* restart.act({ _tag: "skipRestart" });
      assert.include(message, "stays on this build");
      assert.strictEqual((yield* restart.plan)?.status, "skipped");
      assert.deepStrictEqual((yield* restart.current)?.continuing, []);
      const [notice] = yield* notices;
      assert.include(notice?.text ?? "", "The restart is off");
      assert.include(notice?.text ?? "", "finish the migration");
      const late = yield* restart.registerContinue(buddy, "x").pipe(Effect.flip);
      assert.strictEqual(late.message, "No restart is planned.");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
