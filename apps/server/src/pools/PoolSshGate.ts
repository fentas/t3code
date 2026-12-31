// Fork: agent pools. The SSH gate: agents reach the owner's ssh-agent only through T3 Pools, which
// tells callers apart by their systemd scope and asks the owner before a signature. All runs as one
// user, so it stops keys being used by default, not an agent that hunts for the owner's socket.
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  POOLS_SSH_OFF,
  PoolsError,
  type PoolsSsh,
  type PoolsSshAction,
  type PoolsSshGrant,
  type PoolsSshRequest,
} from "@t3tools/contracts/pools";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { forkParked } from "../serverActivation.ts";
import { PoolThreads } from "./PoolThreads.ts";
import { type AgentKey, fingerprint, keyType, type SessionBind } from "./sshAgentProtocol.ts";
import {
  activeGrant,
  callerFor,
  classifyPeer,
  controlGroupPath,
  DURATION_MS,
  type GateCaller,
  type GatePeer,
  hostsForKey,
  isActive,
  peerFromSs,
  REQUEST_WAIT_MS,
} from "./sshGateRules.ts";
import { type GateConnection, GateInUse, listenGate, listIdentities } from "./sshGateProxy.ts";

const EXPIRY_TICK = "30 seconds";
/** `ss -xp` lists every Unix socket of the user; a busy desktop has a few thousand. */
const SS_OUTPUT_BYTES = 32 * 1024 * 1024;
/** How often a grant's last use is written, at most. */
const TOUCH_EVERY_MS = 60_000;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS pool_ssh_grants (
    subject TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    label TEXT NOT NULL,
    thread_id TEXT,
    key_comment TEXT NOT NULL,
    granted_at TEXT NOT NULL,
    expires_at TEXT,
    last_used_at TEXT,
    PRIMARY KEY (subject, fingerprint)
  )`,
];

interface GrantRow {
  readonly subject: string;
  readonly fingerprint: string;
  readonly label: string;
  readonly threadId: string | null;
  readonly keyComment: string;
  readonly grantedAt: string;
  readonly expiresAt: string | null;
  readonly lastUsedAt: string | null;
}

interface Pending {
  readonly request: PoolsSshRequest;
  readonly answer: Deferred.Deferred<boolean>;
}

const fail = (message: string) => new PoolsError({ message });
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const keyName = (comment: string, type: string) => (comment.length > 0 ? comment : type);

export class PoolSshGate extends Context.Service<
  PoolSshGate,
  {
    /** The gate, its keys, grants and waiting requests, for the Pools snapshot. */
    readonly current: Effect.Effect<PoolsSsh>;
    /** Publishes after every change. */
    readonly changes: PubSub.PubSub<void>;
    /** The owner's answers and revocations. */
    readonly act: (action: PoolsSshAction) => Effect.Effect<string, PoolsError>;
  }
>()("t3/pools/PoolSshGate") {}

interface GateSetup {
  readonly status: PoolsSsh["status"];
  readonly reason: string | null;
  readonly socket: string;
  readonly upstream: string;
}

/** Where the gate listens and where the owner's agent is; the gate stays off for dev copies. */
const gateSetup = Effect.gen(function* () {
  const explicit = yield* Config.String("T3_POOLS_SSH_GATE").pipe(Effect.option);
  const launcher = yield* Config.String("T3_POOLS_LAUNCHER").pipe(Effect.option);
  const runtimeDir = yield* Config.String("XDG_RUNTIME_DIR").pipe(Effect.option);
  const upstreamOverride = yield* Config.String("T3_POOLS_SSH_UPSTREAM").pipe(Effect.option);
  const environment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const off = (reason: string): GateSetup => ({ status: "off", reason, socket: "", upstream: "" });
  if (Option.getOrUndefined(explicit) === "off") return off("T3_POOLS_SSH_GATE is off.");
  if (platform !== "linux") return off("The SSH gate needs Linux.");
  if (Option.isNone(runtimeDir)) return off("XDG_RUNTIME_DIR is not set.");
  const socket = Option.isSome(explicit)
    ? explicit.value
    : Option.isSome(launcher)
      ? `${runtimeDir.value}/t3-pools/ssh-gate.sock`
      : null;
  if (socket === null) {
    return off(
      "Only the app that t3-pools starts runs the gate; set T3_POOLS_SSH_GATE for another.",
    );
  }
  const inherited = environment.SSH_AUTH_SOCK;
  const upstream = Option.isSome(upstreamOverride)
    ? upstreamOverride.value
    : inherited !== undefined && inherited !== "" && !inherited.endsWith("/ssh-gate.sock")
      ? inherited
      : `${runtimeDir.value}/ssh-agent.socket`;
  return { status: "on", reason: null, socket, upstream } satisfies GateSetup;
});

const make = Effect.fn("PoolSshGate.make")(function* (sql: SqlClient.SqlClient) {
  const threads = yield* PoolThreads;
  const runner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const agentScope = yield* AgentScope;
  const home = yield* HostProcess.HomeDirectory;
  const environment = yield* HostProcess.Environment;
  const changes = yield* PubSub.sliding<void>(1);
  const changed = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  for (const statement of SCHEMA) yield* sql.unsafe(statement).pipe(Effect.orDie);

  const pending = new Map<string, Pending>();
  const lastTouched = new Map<string, number>();
  const ownControlGroup = yield* fs.readFileString("/proc/self/cgroup").pipe(
    Effect.map(controlGroupPath),
    Effect.orElseSucceed(() => null),
  );

  // ── stored grants ─────────────────────────────────────────────────────────

  const readGrants = sql<GrantRow>`
    SELECT subject, fingerprint, label, thread_id AS "threadId", key_comment AS "keyComment",
      granted_at AS "grantedAt", expires_at AS "expiresAt", last_used_at AS "lastUsedAt"
    FROM pool_ssh_grants ORDER BY granted_at`.pipe(Effect.orElseSucceed((): Array<GrantRow> => []));

  const readAgents = sql<{
    readonly agentId: string;
    readonly name: string;
    readonly threadId: string;
  }>`
    SELECT agent_id AS "agentId", name, thread_id AS "threadId" FROM pool_agents`.pipe(
    Effect.orElseSucceed(() => []),
  );

  const dropExpired = Effect.gen(function* () {
    const now = iso(yield* Clock.currentTimeMillis);
    const gone = yield* sql<{ readonly subject: string }>`
      DELETE FROM pool_ssh_grants WHERE expires_at IS NOT NULL AND expires_at <= ${now}
      RETURNING subject`.pipe(Effect.orElseSucceed(() => []));
    if (gone.length > 0) yield* changed;
  });

  // ── who calls ─────────────────────────────────────────────────────────────

  const peerOf = Effect.fn("PoolSshGate.peerOf")(function* (inode: number | null) {
    const unknown: GatePeer = { kind: "other", name: "unknown process" };
    if (inode === null || ownControlGroup === null) return unknown;
    const listed = yield* runner
      .run({
        command: "ss",
        args: ["-xpH"],
        timeout: "5 seconds",
        maxOutputBytes: SS_OUTPUT_BYTES,
        outputMode: "truncate",
      })
      .pipe(Effect.option);
    const peer = Option.isSome(listed) ? peerFromSs(listed.value.stdout, inode) : null;
    if (peer === null) return unknown;
    const controlGroup = yield* fs.readFileString(`/proc/${peer.pid}/cgroup`).pipe(
      Effect.map(controlGroupPath),
      Effect.orElseSucceed(() => null),
    );
    const groups = yield* agentScope.controlGroups;
    return classifyPeer(controlGroup, peer.command, {
      ownControlGroup,
      scopes: groups?.scopes ?? [],
    });
  });

  const callerOf = Effect.fn("PoolSshGate.callerOf")(function* (
    peer: Exclude<GatePeer, { kind: "owner" }>,
  ) {
    const agents = yield* readAgents;
    const described =
      peer.kind === "thread" ? yield* threads.describe(ThreadId.make(peer.threadId)) : null;
    return callerFor(peer, { agents, threadTitle: described?.title ?? null });
  });

  // ── asking the owner ──────────────────────────────────────────────────────

  const knownHosts = fs.readFileString(`${home}/.ssh/known_hosts`).pipe(
    Effect.orElseSucceed(() => ""),
    Effect.zipWith(
      fs.readFileString("/etc/ssh/ssh_known_hosts").pipe(Effect.orElseSucceed(() => "")),
      (own, system) => `${own}\n${system}`,
    ),
  );

  const describeKey = (upstream: string, blob: Buffer) =>
    Effect.promise(() => listIdentities(upstream)).pipe(
      Effect.map((keys) => {
        const found = keys?.find((key: AgentKey) => key.fingerprint === fingerprint(blob));
        return keyName(found?.comment ?? "", keyType(blob));
      }),
    );

  const desktopNotice = (title: string, body: string) =>
    runner
      .run({
        command: "notify-send",
        args: ["--app-name=T3 Pools", "--urgency=critical", title, body],
        timeout: "10 seconds",
      })
      .pipe(Effect.ignore);

  const tellThread = (request: PoolsSshRequest, text: string) =>
    request.threadId === null ? Effect.void : threads.notify(request.threadId, text, "steer");

  const openRequest = Effect.fn("PoolSshGate.openRequest")(function* (
    upstream: string,
    caller: GateCaller,
    blob: Buffer,
    bind: SessionBind | null,
  ) {
    const keyFingerprint = fingerprint(blob);
    const now = yield* Clock.currentTimeMillis;
    const hosts = bind === null ? [] : hostsForKey(yield* knownHosts, bind.hostKey);
    const request: PoolsSshRequest = {
      requestId: yield* random.uuidV4(),
      subject: caller.subject,
      label: caller.label,
      threadId: caller.threadId === null ? null : ThreadId.make(caller.threadId),
      fingerprint: keyFingerprint,
      keyComment: yield* describeKey(upstream, blob),
      host: hosts[0] ?? null,
      forwarded: bind?.forwarding ?? false,
      askedAt: iso(now),
      deadline: iso(now + REQUEST_WAIT_MS),
    };
    const created: Pending = { request, answer: yield* Deferred.make<boolean>() };
    pending.set(request.requestId, created);
    yield* changed;
    yield* desktopNotice(
      "SSH key request",
      `${request.label} wants to use ${request.keyComment}${request.host === null ? "" : ` for ${request.host}`}. Answer in T3 Pools.`,
    );
    return created;
  });

  const ask = Effect.fn("PoolSshGate.ask")(function* (
    upstream: string,
    caller: GateCaller,
    blob: Buffer,
    bind: SessionBind | null,
  ) {
    const keyFingerprint = fingerprint(blob);
    const waiting = [...pending.values()].find(
      (entry) =>
        entry.request.subject === caller.subject && entry.request.fingerprint === keyFingerprint,
    );
    const entry = waiting ?? (yield* openRequest(upstream, caller, blob, bind));
    const answered = yield* Deferred.await(entry.answer).pipe(
      Effect.timeoutOption(REQUEST_WAIT_MS),
    );
    if (Option.isSome(answered)) return answered.value;
    if (pending.delete(entry.request.requestId)) {
      yield* changed;
      yield* tellThread(
        entry.request,
        `T3 Pools: your use of the SSH key ${entry.request.keyComment} was not answered within 2 minutes, so it failed. Tell the user what you need it for; they can allow it in T3 Pools when you try again.`,
      );
    }
    return false;
  });

  const allowSign = Effect.fn("PoolSshGate.allowSign")(function* (
    upstream: string,
    peer: GatePeer,
    blob: Buffer,
    bind: SessionBind | null,
  ) {
    if (peer.kind === "owner") return true;
    const caller = yield* callerOf(peer);
    const keyFingerprint = fingerprint(blob);
    const now = yield* Clock.currentTimeMillis;
    const grant = activeGrant(yield* readGrants, caller.subject, keyFingerprint, now);
    if (grant === undefined) return yield* ask(upstream, caller, blob, bind);
    const touchKey = `${caller.subject}\n${keyFingerprint}`;
    if (now - (lastTouched.get(touchKey) ?? 0) > TOUCH_EVERY_MS) {
      lastTouched.set(touchKey, now);
      yield* sql`UPDATE pool_ssh_grants SET last_used_at = ${iso(now)}, thread_id = ${caller.threadId}
        WHERE subject = ${caller.subject} AND fingerprint = ${keyFingerprint}`.pipe(Effect.ignore);
      yield* changed;
    }
    return true;
  });

  // ── the socket ────────────────────────────────────────────────────────────

  const setup = yield* gateSetup;
  let status: GateSetup = setup;
  if (setup.status === "on") {
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    const peers = new WeakMap<GateConnection, Promise<GatePeer>>();
    const peerFor = (connection: GateConnection) => {
      const known = peers.get(connection);
      if (known !== undefined) return known;
      const found = run(peerOf(connection.inode));
      peers.set(connection, found);
      return found;
    };
    const started = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          listenGate({
            socketPath: setup.socket,
            upstreamPath: setup.upstream,
            hooks: {
              allowSign: async (connection, key) =>
                run(allowSign(setup.upstream, await peerFor(connection), key, connection.bind)),
              allowManage: async (connection) => (await peerFor(connection)).kind === "owner",
            },
          }),
        catch: (cause) =>
          cause instanceof GateInUse
            ? ("elsewhere" as const)
            : `The gate could not listen: ${String(cause)}`,
      }).pipe(Effect.result),
      (result) =>
        result._tag === "Success" ? Effect.promise(() => result.success.close()) : Effect.void,
    );
    if (started._tag === "Success") {
      // Everything T3 Pools starts from now on reaches the owner's agent through the gate.
      environment.SSH_AUTH_SOCK = setup.socket;
      yield* Effect.logInfo("T3 Pools SSH gate is on", {
        socket: setup.socket,
        upstream: setup.upstream,
      });
    } else {
      const elsewhere = started.failure === "elsewhere";
      status = {
        ...setup,
        status: elsewhere ? "elsewhere" : "off",
        reason: elsewhere ? "Another T3 Pools runs the gate." : started.failure,
      };
      yield* Effect.logWarning("T3 Pools SSH gate is not running", { reason: status.reason });
    }
  }
  // ── what the Pools page shows ─────────────────────────────────────────────

  const current = Effect.gen(function* () {
    if (status.status !== "on") {
      return {
        ...POOLS_SSH_OFF,
        status: status.status,
        reason: status.reason,
        socket: status.socket,
        upstream: status.upstream,
      };
    }
    const keys = yield* Effect.promise(() => listIdentities(status.upstream));
    const now = yield* Clock.currentTimeMillis;
    const agents = yield* readAgents;
    const grants = (yield* readGrants)
      .filter((grant) => isActive(grant, now))
      .map((grant): PoolsSshGrant => {
        const agent = grant.subject.startsWith("agent:")
          ? agents.find((entry) => `agent:${entry.agentId}` === grant.subject)
          : undefined;
        const threadId = agent?.threadId ?? grant.threadId;
        return {
          subject: grant.subject,
          label: agent?.name ?? grant.label,
          threadId: threadId === null ? null : ThreadId.make(threadId),
          fingerprint: grant.fingerprint,
          keyComment: grant.keyComment,
          grantedAt: grant.grantedAt,
          expiresAt: grant.expiresAt,
          lastUsedAt: grant.lastUsedAt,
        };
      });
    return {
      status: "on",
      reason: null,
      socket: status.socket,
      upstream: status.upstream,
      agentReachable: keys !== null,
      keys: (keys ?? []).map((key) => ({
        fingerprint: key.fingerprint,
        comment: key.comment,
        type: key.type,
      })),
      grants,
      requests: [...pending.values()].map((entry) => entry.request),
    } satisfies PoolsSsh;
  });

  const act = Effect.fn("PoolSshGate.act")(function* (action: PoolsSshAction) {
    switch (action._tag) {
      case "answerSshRequest": {
        const entry = pending.get(action.requestId);
        if (entry === undefined) return yield* fail("This request no longer waits.");
        const { request } = entry;
        if (!action.allow) {
          pending.delete(action.requestId);
          yield* Deferred.succeed(entry.answer, false);
          yield* changed;
          yield* tellThread(
            request,
            `T3 Pools: the user did not allow you to use the SSH key ${request.keyComment}${request.host === null ? "" : ` for ${request.host}`}. Do not try again unless the user asks you to.`,
          );
          return `Denied ${request.label} the key ${request.keyComment}.`;
        }
        const duration = action.duration;
        if (duration === undefined) return yield* fail("Say for how long to allow the key.");
        if (duration !== "once") {
          const now = yield* Clock.currentTimeMillis;
          const length = DURATION_MS[duration];
          const expiresAt = length === null ? null : iso(now + length);
          yield* sql`
            INSERT INTO pool_ssh_grants (subject, fingerprint, label, thread_id, key_comment,
              granted_at, expires_at, last_used_at)
            VALUES (${request.subject}, ${request.fingerprint}, ${request.label}, ${request.threadId},
              ${request.keyComment}, ${iso(now)}, ${expiresAt}, ${iso(now)})
            ON CONFLICT (subject, fingerprint) DO UPDATE SET label = excluded.label,
              thread_id = excluded.thread_id, key_comment = excluded.key_comment,
              granted_at = excluded.granted_at, expires_at = excluded.expires_at`.pipe(
            Effect.mapError(() => fail("Could not store the grant.")),
          );
        }
        pending.delete(action.requestId);
        yield* Deferred.succeed(entry.answer, true);
        yield* changed;
        return duration === "once"
          ? `Allowed ${request.label} to use ${request.keyComment} once.`
          : duration === "4h"
            ? `Allowed ${request.label} to use ${request.keyComment} for 4 hours.`
            : `Allowed ${request.label} to use ${request.keyComment} until you revoke it.`;
      }
      case "revokeSshGrant": {
        const removed = yield* sql<{ readonly label: string; readonly keyComment: string }>`
          DELETE FROM pool_ssh_grants WHERE subject = ${action.subject}
            AND fingerprint = ${action.fingerprint}
          RETURNING label, key_comment AS "keyComment"`.pipe(
          Effect.mapError(() => fail("Could not revoke the grant.")),
        );
        const row = removed[0];
        if (row === undefined) return yield* fail("This grant no longer exists.");
        yield* changed;
        return `Revoked ${row.label}'s use of ${row.keyComment}.`;
      }
    }
  });

  yield* dropExpired.pipe(Effect.andThen(Effect.sleep(EXPIRY_TICK)), Effect.forever, forkParked);

  return PoolSshGate.of({ current, changes, act });
});

/** Grants live in `pools.sqlite`, over a connection of their own. */
export const layer = Layer.effect(
  PoolSshGate,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const context = yield* Layer.build(
      NodeSqliteClient.layer({ filename: path.join(config.stateDir, "pools.sqlite") }),
    );
    return yield* make(Context.get(context, SqlClient.SqlClient));
  }),
);
