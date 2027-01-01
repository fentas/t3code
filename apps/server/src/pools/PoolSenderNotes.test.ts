import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { withMessageSenderNote } from "@t3tools/contracts/orchestrationV2";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { poolIdentity, type SenderFacts, senderDetail, SenderNotes } from "./PoolSenderNotes.ts";

const NOW = Date.parse("2027-01-01T23:00:00.000Z");

const facts: SenderFacts = {
  title: "Draft five docs and UX concepts",
  driver: "codex",
  model: "gpt-5.5",
  otherProject: null,
  branch: "main",
  startedBy: "user",
  parentThreadId: null,
  userLastWroteAt: NOW - 3 * 60 * 60 * 1000,
  archived: false,
  isParent: false,
  poolAgent: { name: "docs-lead", role: "reviewer", pools: ["docs", "ops"] },
};

it("names the sending thread as it is now, and keeps the id as the thing to use", () => {
  assert.strictEqual(
    senderDetail(facts, NOW),
    'Its title now is "Draft five docs and UX concepts"; titles can change, the id stays. ' +
      'It runs Codex (gpt-5.5) in your project, branch "main". ' +
      "The user started it; the user last wrote in it 3 h ago. " +
      'Its pool identity is "docs-lead" (reviewer), in "docs", "ops". ' +
      "Read that thread with t3_thread_read to see its context and what the user asked it. " +
      "Reply with t3_thread_send to that thread id.",
  );
});

it("says when an agent started the sender, in another project, with no pool identity", () => {
  const detail = senderDetail(
    {
      ...facts,
      driver: "claudeAgent",
      model: "claude-opus-5-5",
      otherProject: "kubehz-core",
      branch: null,
      startedBy: "agent",
      parentThreadId: "thread:parent",
      userLastWroteAt: null,
      archived: true,
      poolAgent: null,
    },
    NOW,
  );
  assert.include(
    detail,
    'It runs Claude (claude-opus-5-5) in project "kubehz-core", and is archived.',
  );
  assert.include(
    detail,
    'The agent in thread "thread:parent" started it; the user has not written in it.',
  );
  assert.notInclude(detail, "pool identity");
});

it("tells imported sessions, tool starts and T3's own threads apart", () => {
  const started = (startedBy: SenderFacts["startedBy"]) =>
    senderDetail({ ...facts, startedBy, parentThreadId: null }, NOW);
  assert.include(started("imported"), "It was imported from an earlier session of the user;");
  assert.include(started("tools"), "An agent or the t3 CLI started it;");
  assert.include(started("system"), "T3 Code started it;");
  assert.include(started("agent"), "An agent started it;");
});

it("leaves out the reply hint when the sender is the receiver's parent", () => {
  assert.notInclude(senderDetail({ ...facts, isParent: true }, NOW), "t3_thread_send");
  assert.strictEqual(senderDetail(null, NOW), "That thread no longer exists.");
});

it("adds the details after upstream's sentence, and only for a sending thread", () => {
  const message = {
    createdBy: "agent",
    creationSource: "mcp",
    senderThreadId: ThreadId.make("t"),
  } as const;
  assert.strictEqual(
    withMessageSenderNote(message, "Hi", "Its title now is x."),
    '[T3 Code: the agent in T3 thread "t" sent this message, not the user. Its title now is x.]\n\nHi',
  );
  assert.strictEqual(
    withMessageSenderNote(message, "Hi"),
    '[T3 Code: the agent in T3 thread "t" sent this message, not the user.]\n\nHi',
  );
});

it.effect("adds nothing without the production layer", () =>
  Effect.gen(function* () {
    const notes = yield* SenderNotes;
    const detail = yield* notes.detailFor(
      { createdBy: "agent", senderThreadId: ThreadId.make("t") },
      ThreadId.make("r"),
    );
    assert.strictEqual(detail, undefined);
  }),
);

it.effect("reads the pool identity and only its active, unexpired pools", () =>
  Effect.gen(function* () {
    const database = yield* Layer.build(NodeSqliteClient.layer({ filename: ":memory:" }));
    const sql = Context.get(database, SqlClient.SqlClient);
    yield* sql`CREATE TABLE pool_agents (agent_id TEXT, name TEXT, role TEXT, thread_id TEXT)`;
    yield* sql`CREATE TABLE pools (pool_id TEXT, name TEXT, status TEXT)`;
    yield* sql`CREATE TABLE pool_members (pool_id TEXT, agent_id TEXT, expires_at TEXT)`;
    yield* sql`INSERT INTO pool_agents VALUES ('a1', 'docs-lead', ' reviewer ', 'thread:sender')`;
    yield* sql`INSERT INTO pools VALUES ('p1', 'ops', 'active'), ('p2', 'old', 'archived'),
      ('p3', 'docs', 'active'), ('p4', 'gone', 'active')`;
    yield* sql`INSERT INTO pool_members VALUES ('p1', 'a1', NULL), ('p2', 'a1', NULL),
      ('p3', 'a1', '2027-01-02T00:00:00.000Z'), ('p4', 'a1', '2027-01-01T22:00:00.000Z')`;

    assert.deepStrictEqual(yield* poolIdentity(sql, ThreadId.make("thread:sender"), NOW), {
      name: "docs-lead",
      role: "reviewer",
      pools: ["docs", "ops"],
    });
    assert.strictEqual(yield* poolIdentity(sql, ThreadId.make("thread:other"), NOW), null);

    const empty = Context.get(
      yield* Layer.build(NodeSqliteClient.layer({ filename: ":memory:" })),
      SqlClient.SqlClient,
    );
    assert.strictEqual(yield* poolIdentity(empty, ThreadId.make("thread:sender"), NOW), null);
  }).pipe(Effect.scoped),
);
