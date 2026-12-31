// Fork: agent pools.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { NO_AUTO_JOIN, POOLS_SSH_OFF, PoolsError } from "@t3tools/contracts/pools";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../processRunner.ts";
import type { AutoJoinThread } from "./autoJoinRules.ts";
import * as AutoJoin from "./PoolAutoJoin.ts";
import * as PoolKnowledge from "./PoolKnowledge.ts";
import * as PoolRestart from "./PoolRestart.ts";
import * as PoolSshGate from "./PoolSshGate.ts";
import * as PoolService from "./PoolService.ts";
import { PoolThreads } from "./PoolThreads.ts";

const steward = ThreadId.make("thread:steward");
const author = ThreadId.make("thread:author");
const codex = ThreadId.make("thread:codex");
const project = ProjectId.make("project:kubehz");

/** A pool service over an in-memory database and a fresh knowledge folder; notices are recorded. */
const setup = Effect.gen(function* () {
  const notices = yield* Ref.make<
    ReadonlyArray<{ readonly to: ThreadId; readonly text: string; readonly mode: string }>
  >([]);
  const facts = yield* Ref.make<AutoJoin.AutoJoinFacts>({
    threads: [],
    projectRepositories: new Map(),
  });
  const running = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
  const autoJoin = AutoJoin.PoolAutoJoin.of({
    machine: "testbox",
    facts: () => Ref.get(facts),
    runningThreads: Ref.get(running),
  });
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pools-test-" });
  const database = yield* Layer.build(NodeSqliteClient.layer({ filename: ":memory:" }));
  const threads = PoolThreads.of({
    describe: (threadId) => Effect.succeed({ title: `title of ${threadId}`, projectId: project }),
    notify: (to, text, mode = "queue") =>
      Ref.update(notices, (all) => [...all, { to, text, mode }]),
  });
  const knowledge = yield* PoolKnowledge.make(root);
  const sql = Context.get(database, SqlClient.SqlClient);
  const restart = yield* PoolRestart.make(sql).pipe(Effect.provideService(PoolThreads, threads));
  const sshGate = PoolSshGate.PoolSshGate.of({
    current: Effect.succeed(POOLS_SSH_OFF),
    changes: yield* PubSub.sliding<void>(1),
    act: () => Effect.fail(new PoolsError({ message: "The SSH gate is off." })),
  });
  const service = yield* PoolService.make(sql).pipe(
    Effect.provideService(PoolThreads, threads),
    Effect.provideService(PoolSshGate.PoolSshGate, sshGate),
    Effect.provideService(PoolKnowledge.PoolKnowledge, knowledge),
    Effect.provideService(PoolRestart.PoolRestart, restart),
    Effect.provideService(AutoJoin.PoolAutoJoin, autoJoin),
  );
  const noticesTo = (threadId: ThreadId) =>
    Ref.get(notices).pipe(Effect.map((all) => all.filter((notice) => notice.to === threadId)));
  return { service, noticesTo, root, restart, facts, running };
});

const layer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layerSecureRandom,
  ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer)),
);

const poolId = (service: PoolService.PoolService["Service"], name: string) =>
  service.snapshot().pipe(
    Effect.map((snapshot) => {
      const pool = snapshot.pools.find((candidate) => candidate.name === name);
      if (pool === undefined) throw new Error(`no pool ${name}`);
      return pool.poolId;
    }),
  );
const agentId = (service: PoolService.PoolService["Service"], name: string) =>
  service.snapshot().pipe(
    Effect.map((snapshot) => {
      const agent = snapshot.agents.find((candidate) => candidate.name === name);
      if (agent === undefined) throw new Error(`no agent ${name}`);
      return agent.agentId;
    }),
  );

it.layer(layer)("PoolService", (it) => {
  it.effect("names agents and refuses a name another agent holds", () =>
    Effect.gen(function* () {
      const { service } = yield* setup;
      const named = yield* service.whoami(steward, { name: "Steward", role: "gatekeeper" });
      assert.strictEqual(named.agent?.name, "steward");
      assert.strictEqual(named.agent?.threadTitle, "title of thread:steward");
      const clash = yield* Effect.flip(service.whoami(author, { name: "steward" }));
      assert.include(clash.message, "belongs to another agent");
      const invalid = yield* Effect.flip(service.whoami(author, { name: "no spaces allowed" }));
      assert.include(invalid.message, "not a valid agent name");
      const unnamed = yield* service.whoami(codex);
      assert.strictEqual(unnamed.agent, null);
    }),
  );

  it.effect("lets the owner decide a join request by default", () =>
    Effect.gen(function* () {
      const { service, noticesTo } = yield* setup;
      yield* service.act({ _tag: "createPool", name: "kubehz", aim: "Ship kubehz safely" });
      yield* service.whoami(author, { name: "ed" });
      const asked = yield* service.request(author, { pool: "kubehz", aim: "Paperclip work" });
      assert.include(asked, "The owner decides");
      const snapshot = yield* service.snapshot();
      const request = snapshot.requests.find((candidate) => candidate.status === "pending");
      assert.isDefined(request);
      // An agent cannot decide while the pool's approval is the owner's.
      yield* service.whoami(steward, { name: "steward" });
      const refused = yield* Effect.flip(
        service.respond(steward, { requestId: request!.requestId, decision: "accept" }),
      );
      assert.include(refused.message, "owner decides");
      yield* service.act({ _tag: "decideRequest", requestId: request!.requestId, accept: true });
      const who = yield* service.whoami(author);
      assert.deepStrictEqual(
        who.memberships.map((membership) => membership.pool),
        ["kubehz"],
      );
      const told = yield* noticesTo(author);
      assert.isTrue(told.some((notice) => notice.text.includes("accepted your request")));
    }),
  );

  it.effect("hands decisions to leads once the owner promotes one", () =>
    Effect.gen(function* () {
      const { service, noticesTo } = yield* setup;
      yield* service.act({ _tag: "createPool", name: "kubehz", aim: "Ship kubehz" });
      const pool = yield* poolId(service, "kubehz");
      yield* service.whoami(steward, { name: "steward" });
      const stewardId = yield* agentId(service, "steward");
      yield* service.act({
        _tag: "addMember",
        poolId: pool,
        agentId: stewardId,
        aim: "Gate keeping",
      });
      yield* service.act({ _tag: "setMemberRole", poolId: pool, agentId: stewardId, role: "lead" });
      yield* service.act({ _tag: "updatePool", poolId: pool, approval: "leads" });
      yield* service.whoami(author, { name: "ed" });
      yield* service.request(author, {
        pool: "kubehz",
        aim: "Paperclip work",
        until: "2099-01-31",
      });
      const toLead = yield* noticesTo(steward);
      const ask = toLead.find((notice) => notice.text.includes("asks to join"));
      assert.isDefined(ask);
      const requestId = /"requestId": "([^"]+)"/u.exec(ask!.text)?.[1];
      assert.isDefined(requestId);
      const waiting = yield* service.whoami(steward);
      assert.strictEqual(waiting.waitingOnYou.length, 1);
      yield* service.respond(steward, { requestId: requestId!, decision: "accept" });
      const who = yield* service.whoami(author);
      assert.strictEqual(who.memberships[0]?.expiresAt, "2099-01-31T23:59:59.000Z");
    }),
  );

  it.effect("delivers invitations to the invited agent only", () =>
    Effect.gen(function* () {
      const { service, noticesTo } = yield* setup;
      yield* service.act({ _tag: "createPool", name: "ops", aim: "Ops agents", approval: "leads" });
      const pool = yield* poolId(service, "ops");
      yield* service.whoami(steward, { name: "steward" });
      yield* service.whoami(codex, { name: "codex-ops" });
      yield* service.whoami(author, { name: "ed" });
      const stewardId = yield* agentId(service, "steward");
      yield* service.act({
        _tag: "addMember",
        poolId: pool,
        agentId: stewardId,
        aim: "lead",
        role: "lead",
      });
      yield* service.invite(steward, { pool: "ops", agent: "codex-ops", aim: "Port the ops app" });
      const invitation = (yield* noticesTo(codex)).find((notice) =>
        notice.text.includes("invites you"),
      );
      const requestId = /"requestId": "([^"]+)"/u.exec(invitation?.text ?? "")?.[1] ?? "";
      const notInvitee = yield* Effect.flip(
        service.respond(author, { requestId, decision: "accept" }),
      );
      assert.include(notInvitee.message, "Only the invited agent");
      yield* service.respond(codex, { requestId, decision: "accept" });
      const pools = yield* service.listPools(codex, "ops");
      assert.deepStrictEqual(pools[0]?.members?.map((member) => member.name).sort(), [
        "codex-ops",
        "steward",
      ]);
      // The owner can take back an invitation the agent has not answered; the agent is told.
      yield* service.invite(steward, { pool: "ops", agent: "ed", aim: "Review the ops app" });
      const open = (yield* service.snapshot()).requests.find(
        (request) => request.kind === "invite" && request.status === "pending",
      );
      assert.isDefined(open);
      yield* service.act({ _tag: "withdrawRequest", requestId: open!.requestId });
      const toInvitee = yield* noticesTo(author);
      assert.isTrue(toInvitee.some((notice) => notice.text.includes("withdrew the invitation")));
    }),
  );

  it.effect("plans sends to other members with a header naming pool and sender", () =>
    Effect.gen(function* () {
      const { service } = yield* setup;
      yield* service.act({ _tag: "createPool", name: "kubehz", aim: "Ship kubehz" });
      const pool = yield* poolId(service, "kubehz");
      yield* service.whoami(steward, { name: "steward", role: "gatekeeper" });
      yield* service.whoami(author, { name: "ed" });
      yield* service.whoami(codex, { name: "w5" });
      for (const name of ["steward", "ed"]) {
        const id = yield* agentId(service, name);
        yield* service.act({ _tag: "addMember", poolId: pool, agentId: id, aim: "work" });
      }
      const outsider = yield* Effect.flip(service.planSend(codex, { pool: "kubehz" }));
      assert.include(outsider.message, "not a member");
      const plan = yield* service.planSend(steward, { pool: "kubehz" });
      assert.deepStrictEqual(
        plan.targets.map((agent) => agent.name),
        ["ed"],
      );
      assert.include(plan.header, "[pool kubehz · from steward (gatekeeper) · to all members]");
      const notMember = yield* Effect.flip(service.planSend(steward, { pool: "kubehz", to: "w5" }));
      assert.include(notMember.message, "not another member");
      yield* service.recordSend(plan, plan.targets, "hello");
      const snapshot = yield* service.snapshot();
      assert.strictEqual(snapshot.messages[0]?.text, "hello");
    }),
  );

  it.effect("drops expired memberships and lets members leave", () =>
    Effect.gen(function* () {
      // The test clock starts in 1970; move it past the membership's end.
      yield* TestClock.setTime(Date.parse("2026-12-30T12:00:00Z"));
      const { service } = yield* setup;
      yield* service.act({ _tag: "createPool", name: "kubehz", aim: "Ship kubehz" });
      const pool = yield* poolId(service, "kubehz");
      yield* service.whoami(author, { name: "ed" });
      yield* service.whoami(steward, { name: "steward" });
      const ed = yield* agentId(service, "ed");
      const st = yield* agentId(service, "steward");
      yield* service.act({
        _tag: "addMember",
        poolId: pool,
        agentId: ed,
        aim: "old",
        until: "2000-01-01",
      });
      yield* service.act({ _tag: "addMember", poolId: pool, agentId: st, aim: "gate" });
      const expired = yield* service.whoami(author);
      assert.strictEqual(expired.memberships.length, 0);
      yield* service.act({ _tag: "addMember", poolId: pool, agentId: ed, aim: "again" });
      const refused = yield* Effect.flip(
        service.leave(author, { pool: "kubehz", agent: "steward" }),
      );
      assert.include(refused.message, "removes members");
      yield* service.leave(author, { pool: "kubehz", note: "done" });
      const after = yield* service.whoami(author);
      assert.strictEqual(after.memberships.length, 0);
    }),
  );

  it.effect("turns an agent's proposed pool into an active one when the owner accepts", () =>
    Effect.gen(function* () {
      const { service } = yield* setup;
      yield* service.whoami(author, { name: "ed" });
      yield* service.request(author, {
        pool: "paperclip",
        aim: "Run Paperclip on kubehz",
        create: true,
      });
      const proposed = yield* service.snapshot();
      assert.strictEqual(proposed.pools[0]?.status, "proposed");
      const request = proposed.requests.find((candidate) => candidate.kind === "pool");
      yield* service.act({ _tag: "decideRequest", requestId: request!.requestId, accept: true });
      const pools = yield* service.listPools(author, "paperclip");
      assert.strictEqual(pools[0]?.status, "active");
      assert.strictEqual(pools[0]?.youAre, "lead");
    }),
  );

  it.effect("writes, finds and guards the knowledge base", () =>
    Effect.gen(function* () {
      const { service, root } = yield* setup;
      const fs = yield* FileSystem.FileSystem;
      yield* service.act({
        _tag: "createPool",
        name: "host",
        aim: "This PC",
        knowledgeWrite: "members",
      });
      const pool = yield* poolId(service, "host");
      yield* service.whoami(author, { name: "ed" });
      const ed = yield* agentId(service, "ed");
      yield* service.act({ _tag: "addMember", poolId: pool, agentId: ed, aim: "learn" });
      const first = yield* service.writeKnowledge(author, {
        pool: "host",
        title: "One heavy job per host",
        body: "Builds and tests take the heavy lock; run one heavy job per host at a time.",
        tags: ["lock", "host"],
      });
      assert.strictEqual(first.slug, "one-heavy-job-per-host");
      assert.isTrue(yield* fs.exists(`${root}/host/one-heavy-job-per-host.md`));
      const second = yield* service.writeKnowledge(author, {
        pool: "host",
        title: "Heavy lock for host jobs",
        body: "Take the heavy lock before builds and tests; one heavy job per host.",
        tags: ["lock"],
      });
      assert.deepStrictEqual(
        second.similar.map((entry) => entry.slug),
        ["one-heavy-job-per-host"],
      );
      const hits = yield* service.searchKnowledge(author, { query: "heavy lock" });
      assert.strictEqual(hits.length, 2);
      const entry = yield* service.readKnowledgeAsAgent(author, { pool: "host", slug: first.slug });
      assert.strictEqual(entry.author, "ed");
      assert.include(entry.body, "heavy lock");
      yield* service.act({ _tag: "updatePool", poolId: pool, knowledgeWrite: "owner" });
      const refused = yield* Effect.flip(
        service.writeKnowledge(author, { pool: "host", title: "x", body: "y" }),
      );
      assert.include(refused.message, "Only the owner writes");
      yield* service.act({ _tag: "deleteKnowledge", poolId: pool, slug: second.slug });
      const snapshot = yield* service.snapshot();
      assert.deepStrictEqual(
        snapshot.knowledge.map((summary) => summary.slug),
        ["one-heavy-job-per-host"],
      );
    }),
  );

  it.effect("auto-join adds agents by rule, names started threads and holds messages to all", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-31T12:00:00Z"));
      const { service, facts, running, noticesTo } = yield* setup;
      const child = ThreadId.make("thread:child");
      const thread = (
        threadId: ThreadId,
        projectId: string,
        extra: Partial<AutoJoinThread> = {},
      ): AutoJoinThread => ({
        threadId,
        projectId,
        title: "work",
        open: true,
        parentThreadId: null,
        startedByAgent: false,
        repository: null,
        ...extra,
      });
      const started = { title: "Eval oracles", parentThreadId: steward, startedByAgent: true };
      yield* Ref.set(facts, {
        threads: [
          thread(steward, project),
          thread(author, "project:other"),
          thread(child, "project:other", started),
        ],
        projectRepositories: new Map(),
      });
      yield* service.act({
        _tag: "createPool",
        name: "kubehz",
        aim: "Ship kubehz",
        projectIds: [project],
      });
      const pool = yield* poolId(service, "kubehz");
      yield* service.whoami(steward, { name: "steward" });
      yield* service.whoami(author, { name: "ed" });
      const rules = { ...NO_AUTO_JOIN, projects: true, startedByMembers: true };

      // The preview changes nothing; saving the rules applies them at once.
      const preview = yield* service.act({
        _tag: "previewAutoJoin",
        poolId: pool,
        autoJoin: rules,
      });
      assert.include(preview, "steward (agents in its projects)");
      assert.strictEqual((yield* service.snapshot()).pools[0]?.members.length, 0);
      yield* service.act({ _tag: "updatePool", poolId: pool, autoJoin: rules });
      yield* service.reconcileAutoJoin();
      const members = (yield* service.snapshot()).pools[0]?.members ?? [];
      const viaOf = (name: string) =>
        Effect.map(agentId(service, name), (id) => members.find((m) => m.agentId === id)?.via);
      assert.strictEqual(yield* viaOf("steward"), "project");
      assert.strictEqual(yield* viaOf("steward-eval-oracles"), "startedBy");
      assert.isUndefined(yield* viaOf("ed"));

      // A message to all waits for the auto member's next running turn, then joins it.
      const plan = yield* service
        .planSend(steward, { pool: "kubehz" })
        .pipe(Effect.catch(() => Effect.die("steward should be a member")));
      assert.deepStrictEqual(
        plan.held.map((agent) => agent.name),
        ["steward-eval-oracles"],
      );
      assert.strictEqual(plan.targets.length, 0);
      yield* service.recordSend(plan, [], "hello all");
      yield* service.deliverHeldNotices();
      assert.strictEqual((yield* noticesTo(child)).length, 0);
      yield* Ref.set(running, [child]);
      yield* service.deliverHeldNotices();
      const toChild = yield* noticesTo(child);
      assert.strictEqual(toChild.length, 1);
      assert.strictEqual(toChild[0]?.mode, "steer");
      assert.include(toChild[0]?.text ?? "", "You joined the pool");
      assert.include(toChild[0]?.text ?? "", "hello all");

      // Archived, it leaves; reopened, it joins again; removed by the owner, it stays out.
      const childId = yield* agentId(service, "steward-eval-oracles");
      const isIn = Effect.map(service.snapshot(), (snapshot) =>
        (snapshot.pools[0]?.members ?? []).some((member) => member.agentId === childId),
      );
      yield* Ref.update(facts, (current) => ({
        ...current,
        threads: current.threads.map((t) => (t.threadId === child ? { ...t, open: false } : t)),
      }));
      yield* service.reconcileAutoJoin();
      assert.isFalse(yield* isIn);
      yield* Ref.update(facts, (current) => ({
        ...current,
        threads: current.threads.map((t) => (t.threadId === child ? { ...t, open: true } : t)),
      }));
      yield* service.reconcileAutoJoin();
      assert.isTrue(yield* isIn);
      yield* service.act({ _tag: "removeMember", poolId: pool, agentId: childId });
      yield* service.reconcileAutoJoin();
      assert.isFalse(yield* isIn);
      const keptOut = yield* service.act({
        _tag: "previewAutoJoin",
        poolId: pool,
        autoJoin: rules,
      });
      assert.include(keptOut, "Stays out, removed or left before: steward-eval-oracles");
    }),
  );
});
