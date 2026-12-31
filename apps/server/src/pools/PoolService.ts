// Fork: agent pools. Names bound to T3 threads, pools across projects, join requests and invitations.
// State lives in its own pools.sqlite, outside T3's migrated database, so upstream migrations never
// collide with it. Messages go out as agent-to-agent thread messages (mcp/toolkits/pools).
import { type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isPoolsRestartAction,
  isPoolsSshAction,
  NO_AUTO_JOIN,
  POOLS_OWNER,
  PoolsError,
  type Pool,
  type PoolAgent,
  type PoolAutoJoin,
  type PoolAutoJoinVia,
  type PoolApproval,
  type PoolKnowledgeEntry,
  type PoolKnowledgeKind,
  type PoolKnowledgeWrite,
  type PoolMember,
  type PoolMemberRole,
  type PoolMessage,
  type PoolRequest,
  type PoolRequestKind,
  type PoolRequestStatus,
  type PoolsAction,
  type PoolsSnapshot,
  type PoolStatus,
} from "@t3tools/contracts/pools";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";
import {
  exclusionKey,
  hasAutoJoin,
  matchingRule,
  planChildNames,
  planMembership,
  type AutoJoinInput,
} from "./autoJoinRules.ts";
import * as AutoJoin from "./PoolAutoJoin.ts";
import * as PoolKnowledge from "./PoolKnowledge.ts";
import * as PoolRestart from "./PoolRestart.ts";
import * as PoolSshGate from "./PoolSshGate.ts";
import { PoolThreads } from "./PoolThreads.ts";
import {
  actorKey,
  canDecide,
  canWriteKnowledge,
  isLead,
  isMember,
  isActive,
  NAME_RULE,
  normalizeName,
  OWNER,
  type PoolActor,
} from "./poolRules.ts";

export interface WhoAmI {
  readonly agent: PoolAgent | null;
  readonly memberships: ReadonlyArray<{
    readonly pool: string;
    readonly role: PoolMemberRole;
    readonly aim: string;
    readonly expiresAt: string | null;
    /** The auto-join rule it joined by, or null. */
    readonly via: PoolAutoJoinVia | null;
  }>;
  /** Requests waiting on this agent: invitations to it, and requests it may decide. */
  readonly waitingOnYou: ReadonlyArray<PoolRequestView>;
  readonly yourRequests: ReadonlyArray<PoolRequestView>;
}

export interface PoolRequestView {
  readonly requestId: string;
  readonly pool: string;
  readonly kind: PoolRequestKind;
  readonly agent: string;
  readonly requestedBy: string;
  readonly aim: string;
  readonly needs: string;
  readonly until: string | null;
  readonly status: PoolRequestStatus;
}

export interface PoolView {
  readonly name: string;
  readonly aim: string;
  readonly status: PoolStatus;
  readonly approval: PoolApproval;
  readonly knowledgeWrite: PoolKnowledgeWrite;
  readonly projects: ReadonlyArray<string>;
  readonly memberCount: number;
  readonly leads: ReadonlyArray<string>;
  /** Who joins by themselves, without a request. */
  readonly autoJoin: PoolAutoJoin;
  readonly youAre: "lead" | "member" | "requested" | "invited" | "outside";
  /** Only for members: who is in the pool and how to reach them. */
  readonly members?: ReadonlyArray<{
    readonly name: string;
    readonly role: PoolMemberRole;
    readonly agentRole: string;
    readonly aim: string;
    readonly thread: string;
    readonly threadTitle: string | null;
    readonly expiresAt: string | null;
    readonly via: PoolAutoJoinVia | null;
  }>;
  readonly recentMessages?: ReadonlyArray<{
    readonly from: string;
    readonly to: string | null;
    readonly text: string;
    readonly at: string;
  }>;
  readonly knowledge?: ReadonlyArray<{
    readonly slug: string;
    readonly title: string;
    readonly kind: string;
  }>;
}

export interface SendPlan {
  readonly pool: string;
  readonly from: PoolAgent;
  readonly targets: ReadonlyArray<PoolAgent>;
  /** Members who joined by a rule: a message to all reaches them in their next turn. */
  readonly held: ReadonlyArray<PoolAgent>;
  /** The header that names the pool and sender; the receiving agent reads it first. */
  readonly header: string;
}

export class PoolService extends Context.Service<
  PoolService,
  {
    readonly subscribe: () => Stream.Stream<PoolsSnapshot, PoolsError>;
    readonly snapshot: () => Effect.Effect<PoolsSnapshot, PoolsError>;
    readonly act: (action: PoolsAction) => Effect.Effect<string, PoolsError>;
    readonly readKnowledge: (
      poolId: string,
      slug: string,
    ) => Effect.Effect<PoolKnowledgeEntry, PoolsError>;

    readonly whoami: (
      caller: ThreadId,
      register?: { readonly name: string; readonly role?: string | undefined },
    ) => Effect.Effect<WhoAmI, PoolsError>;
    readonly listPools: (
      caller: ThreadId,
      pool?: string,
    ) => Effect.Effect<ReadonlyArray<PoolView>, PoolsError>;
    readonly request: (
      caller: ThreadId,
      input: {
        readonly pool: string;
        readonly aim: string;
        readonly needs?: string | undefined;
        readonly until?: string | undefined;
        /** Propose a new pool with this name and aim instead of joining one. */
        readonly create?: boolean | undefined;
      },
    ) => Effect.Effect<string, PoolsError>;
    readonly invite: (
      caller: ThreadId,
      input: {
        readonly pool: string;
        readonly agent: string;
        readonly aim: string;
        readonly until?: string | undefined;
      },
    ) => Effect.Effect<string, PoolsError>;
    readonly respond: (
      caller: ThreadId,
      input: {
        readonly requestId: string;
        readonly decision: "accept" | "decline" | "withdraw";
        readonly note?: string | undefined;
      },
    ) => Effect.Effect<string, PoolsError>;
    readonly leave: (
      caller: ThreadId,
      input: {
        readonly pool: string;
        readonly agent?: string | undefined;
        readonly note?: string | undefined;
      },
    ) => Effect.Effect<string, PoolsError>;
    readonly add: (
      caller: ThreadId,
      input: {
        readonly pool: string;
        readonly threadId: ThreadId;
        readonly name?: string | undefined;
        readonly role?: string | undefined;
        readonly aim: string;
        readonly until?: string | undefined;
      },
    ) => Effect.Effect<string, PoolsError>;
    readonly planSend: (
      caller: ThreadId,
      input: { readonly pool: string; readonly to?: string | undefined },
    ) => Effect.Effect<SendPlan, PoolsError>;
    readonly recordSend: (
      plan: SendPlan,
      delivered: ReadonlyArray<PoolAgent>,
      text: string,
    ) => Effect.Effect<void, PoolsError>;
    /** Applies the pools' auto-join rules: names started threads, adds and removes members. */
    readonly reconcileAutoJoin: () => Effect.Effect<void, PoolsError>;
    /** Steers held pool messages into the running turns of their agents. */
    readonly deliverHeldNotices: () => Effect.Effect<void, PoolsError>;
    readonly searchKnowledge: (
      caller: ThreadId,
      input: { readonly query: string; readonly pool?: string | undefined },
    ) => Effect.Effect<ReadonlyArray<PoolKnowledge.KnowledgeSearchHit>, PoolsError>;
    readonly readKnowledgeAsAgent: (
      caller: ThreadId,
      input: { readonly pool: string; readonly slug: string },
    ) => Effect.Effect<PoolKnowledgeEntry, PoolsError>;
    readonly writeKnowledge: (
      caller: ThreadId,
      input: {
        readonly pool: string;
        readonly slug?: string | undefined;
        readonly title: string;
        readonly kind?: PoolKnowledgeKind | undefined;
        readonly tags?: ReadonlyArray<string> | undefined;
        readonly body: string;
      },
    ) => Effect.Effect<PoolKnowledge.KnowledgeWriteResult, PoolsError>;
  }
>()("t3/pools/PoolService") {}

const fail = (message: string) => new PoolsError({ message });
const isPoolsError = Schema.is(PoolsError);

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS pool_agents (
    agent_id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT '',
    thread_id TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS pools (
    pool_id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    aim TEXT NOT NULL,
    status TEXT NOT NULL,
    approval TEXT NOT NULL,
    knowledge_write TEXT NOT NULL,
    project_ids_json TEXT NOT NULL DEFAULT '[]',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS pool_members (
    pool_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    role TEXT NOT NULL,
    aim TEXT NOT NULL,
    joined_at TEXT NOT NULL,
    expires_at TEXT,
    PRIMARY KEY (pool_id, agent_id)
  )`,
  `CREATE TABLE IF NOT EXISTS pool_requests (
    request_id TEXT PRIMARY KEY,
    pool_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    requested_by TEXT NOT NULL,
    aim TEXT NOT NULL,
    needs TEXT NOT NULL DEFAULT '',
    until TEXT,
    status TEXT NOT NULL,
    decided_by TEXT,
    decision_note TEXT,
    created_at TEXT NOT NULL,
    decided_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS pool_messages (
    message_id TEXT PRIMARY KEY,
    pool_id TEXT NOT NULL,
    from_agent_id TEXT NOT NULL,
    to_agent_id TEXT,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS pool_messages_by_time ON pool_messages (created_at)`,
  // Removed from a pool, or left it: its auto-join rule does not add the agent back.
  `CREATE TABLE IF NOT EXISTS pool_auto_exclusions (
    pool_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (pool_id, agent_id)
  )`,
  // Pool messages for members who joined by a rule, until their next running turn.
  `CREATE TABLE IF NOT EXISTS pool_held_notices (
    notice_id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS pool_held_notices_by_agent ON pool_held_notices (agent_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS pool_requests_by_status ON pool_requests (status, created_at)`,
];

/** Columns added after the tables first shipped: [table, column, definition]. */
const ADDED_COLUMNS: ReadonlyArray<readonly [string, string, string]> = [
  ["pools", "auto_join_json", "TEXT NOT NULL DEFAULT '{}'"],
  ["pool_members", "via", "TEXT"],
];

interface AgentRow {
  readonly agentId: string;
  readonly name: string;
  readonly role: string;
  readonly threadId: string;
  readonly createdAt: string;
}
interface PoolRow {
  readonly poolId: string;
  readonly name: string;
  readonly aim: string;
  readonly status: PoolStatus;
  readonly approval: PoolApproval;
  readonly knowledgeWrite: PoolKnowledgeWrite;
  readonly projectIdsJson: string;
  readonly autoJoinJson: string;
  readonly createdBy: string;
  readonly createdAt: string;
}
interface MemberRow extends PoolMember {
  readonly poolId: string;
}

const MAX_MESSAGES = 200;
const MAX_HELD_PER_AGENT = 20;
const HELD_NOTICE_CHARS = 12000;
const HELD_NOTICE_DAYS = 7;
const AUTO_JOIN_TICK = "30 seconds";
const AUTO_JOIN_VIA: ReadonlyArray<PoolAutoJoinVia> = [
  "project",
  "repository",
  "machine",
  "startedBy",
];

const parseAutoJoin = (json: string): PoolAutoJoin => {
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value !== "object" || value === null) return NO_AUTO_JOIN;
    const rule = (key: keyof PoolAutoJoin) => (value as Record<string, unknown>)[key] === true;
    return {
      machine: rule("machine"),
      projects: rule("projects"),
      repositories: rule("repositories"),
      startedByMembers: rule("startedByMembers"),
    };
  } catch {
    return NO_AUTO_JOIN;
  }
};

const parseVia = (value: string | null): PoolAutoJoinVia | null =>
  AUTO_JOIN_VIA.find((via) => via === value) ?? null;
const MAX_DECIDED_REQUESTS = 50;
const MESSAGE_LOG_CHARS = 2000;

const encodeProjectIds = (ids: ReadonlyArray<ProjectId>): string => JSON.stringify(ids);
const encodeIds = (ids: ReadonlyArray<string>): string => JSON.stringify(ids);
const encodeAutoJoin = (rules: PoolAutoJoin): string => JSON.stringify(rules);

const parseProjectIds = (json: string): ReadonlyArray<ProjectId> => {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value)
      ? value.filter((item): item is ProjectId => typeof item === "string")
      : [];
  } catch {
    return [];
  }
};

/** `until` is a date or an ISO time; a bare date means the end of that day. */
const normalizeUntil = (until: string | undefined | null): string | null | "invalid" => {
  if (until === undefined || until === null || until.trim() === "") return null;
  const value = /^\d{4}-\d{2}-\d{2}$/u.test(until.trim())
    ? `${until.trim()}T23:59:59Z`
    : until.trim();
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? "invalid" : DateTime.formatIso(DateTime.makeUnsafe(ms));
};

export const make = Effect.fn("PoolService.make")(function* (sql: SqlClient.SqlClient) {
  const random = yield* SecureRandom.SecureRandom;
  const threads = yield* PoolThreads;
  const knowledge = yield* PoolKnowledge.PoolKnowledge;
  const restart = yield* PoolRestart.PoolRestart;
  const sshGate = yield* PoolSshGate.PoolSshGate;
  const autoJoin = yield* AutoJoin.PoolAutoJoin;
  const changes = yield* PubSub.sliding<void>(1);
  const changed = PubSub.publish(changes, undefined).pipe(Effect.asVoid);

  for (const statement of SCHEMA) yield* sql.unsafe(statement).pipe(Effect.orDie);
  for (const [table, column, definition] of ADDED_COLUMNS) {
    const columns = yield* sql<{
      readonly name: string;
    }>`SELECT name FROM pragma_table_info(${table})`.pipe(Effect.orDie);
    if (!columns.some((existing) => existing.name === column))
      yield* sql
        .unsafe(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
        .pipe(Effect.orDie);
  }

  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const newId = (prefix: string) => Effect.map(random.uuidV4(), (uuid) => `${prefix}_${uuid}`);
  const db = <A, E, R>(effect: Effect.Effect<A, E, R>, what: string) =>
    effect.pipe(
      Effect.mapError((cause) => (isPoolsError(cause) ? cause : fail(`Could not ${what}.`))),
    );

  // ── reads ────────────────────────────────────────────────────────────────

  const agents = () =>
    sql<AgentRow>`SELECT agent_id AS "agentId", name, role, thread_id AS "threadId",
        created_at AS "createdAt" FROM pool_agents ORDER BY name`;
  const poolRows = () =>
    sql<PoolRow>`SELECT pool_id AS "poolId", name, aim, status, approval,
        knowledge_write AS "knowledgeWrite", project_ids_json AS "projectIdsJson",
        auto_join_json AS "autoJoinJson",
        created_by AS "createdBy", created_at AS "createdAt" FROM pools ORDER BY name`;
  const memberRows = () =>
    sql<Omit<MemberRow, "via"> & { readonly via: string | null }>`SELECT pool_id AS "poolId",
        agent_id AS "agentId", role, aim, joined_at AS "joinedAt", expires_at AS "expiresAt", via
        FROM pool_members ORDER BY joined_at`.pipe(
      Effect.map((rows): ReadonlyArray<MemberRow> =>
        rows.map((row) => ({ ...row, via: parseVia(row.via) })),
      ),
    );
  const requestRows = () =>
    sql<PoolRequest>`SELECT request_id AS "requestId", pool_id AS "poolId", agent_id AS "agentId",
        kind, requested_by AS "requestedBy", aim, needs, until, status, decided_by AS "decidedBy",
        decision_note AS "decisionNote", created_at AS "createdAt", decided_at AS "decidedAt"
        FROM pool_requests
        WHERE status = 'pending'
          OR request_id IN (SELECT request_id FROM pool_requests WHERE status != 'pending'
            ORDER BY decided_at DESC LIMIT ${MAX_DECIDED_REQUESTS})
        ORDER BY created_at DESC`;
  const messageRows = (limit: number) =>
    sql<PoolMessage>`SELECT message_id AS "messageId", pool_id AS "poolId",
        from_agent_id AS "fromAgentId", to_agent_id AS "toAgentId", text, created_at AS "createdAt"
        FROM pool_messages ORDER BY created_at DESC LIMIT ${limit}`;

  const toAgent = (row: AgentRow) =>
    threads.describe(ThreadId.make(row.threadId)).pipe(
      Effect.map((thread): PoolAgent => ({
        agentId: row.agentId,
        name: row.name,
        role: row.role,
        threadId: ThreadId.make(row.threadId),
        projectId: thread?.projectId ?? null,
        threadTitle: thread?.title ?? null,
        createdAt: row.createdAt,
      })),
    );

  /** Everything, with expired memberships dropped first. */
  const state = Effect.gen(function* () {
    const at = yield* now;
    yield* sql`DELETE FROM pool_members WHERE expires_at IS NOT NULL AND expires_at <= ${at}`;
    const [agentList, pools, members, requests, messages] = yield* Effect.all([
      agents().pipe(Effect.flatMap((rows) => Effect.forEach(rows, toAgent))),
      poolRows(),
      memberRows(),
      requestRows(),
      messageRows(MAX_MESSAGES),
    ]);
    const poolList: Array<Pool> = pools.map((row) => ({
      poolId: row.poolId,
      name: row.name,
      aim: row.aim,
      status: row.status,
      approval: row.approval,
      knowledgeWrite: row.knowledgeWrite,
      projectIds: [...parseProjectIds(row.projectIdsJson)],
      autoJoin: parseAutoJoin(row.autoJoinJson),
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      members: members
        .filter((member) => member.poolId === row.poolId)
        .map(({ poolId: _poolId, ...member }) => member),
    }));
    return { at, agents: agentList, pools: poolList, requests, messages };
  });

  type State = Effect.Success<typeof state>;

  const findPool = (current: State, ref: string) => {
    const key = ref.trim().toLowerCase();
    return current.pools.find((pool) => pool.poolId === ref || pool.name === key);
  };
  const requirePool = (current: State, ref: string) => {
    const pool = findPool(current, ref);
    return pool === undefined
      ? Effect.fail(fail(`No pool is called "${ref}". Call pool_list to see the pools.`))
      : Effect.succeed(pool);
  };
  const findAgent = (current: State, ref: string) => {
    const key = ref.trim().toLowerCase();
    return current.agents.find((agent) => agent.agentId === ref || agent.name === key);
  };
  const requireAgent = (current: State, ref: string) => {
    const agent = findAgent(current, ref);
    return agent === undefined
      ? Effect.fail(fail(`No agent is called "${ref}".`))
      : Effect.succeed(agent);
  };
  const agentOfThread = (current: State, threadId: ThreadId) =>
    current.agents.find((agent) => agent.threadId === threadId);
  const requireCallerAgent = (current: State, caller: ThreadId) => {
    const agent = agentOfThread(current, caller);
    return agent === undefined
      ? Effect.fail(
          fail(
            'This thread has no agent name yet. Call agent_whoami with a name, e.g. { "name": "steward" }.',
          ),
        )
      : Effect.succeed(agent);
  };
  const nameOf = (current: State, id: string) =>
    id === POOLS_OWNER
      ? "the owner"
      : (current.agents.find((agent) => agent.agentId === id)?.name ?? id);

  const viewRequest = (current: State, request: PoolRequest): PoolRequestView => ({
    requestId: request.requestId,
    pool: current.pools.find((pool) => pool.poolId === request.poolId)?.name ?? request.poolId,
    kind: request.kind,
    agent: nameOf(current, request.agentId),
    requestedBy: nameOf(current, request.requestedBy),
    aim: request.aim,
    needs: request.needs,
    until: request.until,
    status: request.status,
  });

  const knowledgePool = (pool: Pick<Pool, "poolId" | "name">) => ({
    poolId: pool.poolId,
    poolName: pool.name,
  });

  const snapshot = Effect.fn("PoolService.snapshot")(function* () {
    const current = yield* db(state, "read the pools");
    const entries = yield* Effect.forEach(current.pools, (pool) =>
      knowledge.list(knowledgePool(pool)).pipe(Effect.orElseSucceed(() => [])),
    );
    return {
      agents: current.agents,
      pools: current.pools,
      requests: current.requests,
      messages: current.messages,
      knowledge: entries.flat(),
      knowledgeRoot: knowledge.root,
      restart: yield* restart.current.pipe(Effect.orElseSucceed(() => null)),
      machine: autoJoin.machine,
      ssh: yield* sshGate.current,
    } satisfies PoolsSnapshot;
  });

  const subscribe = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        const restartChanges = yield* PubSub.subscribe(restart.changes);
        const sshChanges = yield* PubSub.subscribe(sshGate.changes);
        return Stream.concat(
          Stream.fromEffect(snapshot()),
          Stream.mergeAll(
            [
              Stream.fromSubscription(subscription),
              Stream.fromSubscription(restartChanges),
              Stream.fromSubscription(sshChanges),
            ],
            { concurrency: "unbounded" },
          ).pipe(Stream.mapEffect(() => snapshot())),
        );
      }),
    );

  // ── writes ───────────────────────────────────────────────────────────────

  const notifyAgent = (agent: PoolAgent | undefined, text: string) =>
    agent === undefined ? Effect.void : threads.notify(agent.threadId, text);

  const notifyDeciders = (current: State, pool: Pool, text: string, except?: string) =>
    pool.approval === "leads"
      ? Effect.forEach(
          pool.members.filter(
            (member) =>
              member.role === "lead" && isActive(member, current.at) && member.agentId !== except,
          ),
          (member) =>
            notifyAgent(
              current.agents.find((agent) => agent.agentId === member.agentId),
              text,
            ),
          { discard: true },
        )
      : Effect.void;

  const registerAgent = Effect.fn("PoolService.registerAgent")(function* (
    current: State,
    threadId: ThreadId,
    rawName: string,
    role: string | undefined,
  ) {
    const name = normalizeName(rawName);
    if (name === undefined)
      return yield* fail(`"${rawName}" is not a valid agent name: ${NAME_RULE}.`);
    const owner = current.agents.find((agent) => agent.name === name);
    const mine = agentOfThread(current, threadId);
    if (owner !== undefined && owner.agentId !== mine?.agentId)
      return yield* fail(`The name "${name}" belongs to another agent. Pick another one.`);
    const at = current.at;
    if (mine !== undefined) {
      yield* sql`UPDATE pool_agents SET name = ${name}, role = COALESCE(${role ?? null}, role),
            updated_at = ${at} WHERE agent_id = ${mine.agentId}`;
      return mine.agentId;
    }
    const agentId = yield* newId("agent");
    yield* sql`INSERT INTO pool_agents (agent_id, name, role, thread_id, created_at, updated_at)
          VALUES (${agentId}, ${name}, ${role ?? ""}, ${threadId}, ${at}, ${at})`;
    return agentId;
  });

  /** `via` null: invited, added or accepted, which also lifts an exclusion from auto-join. */
  const addMembership = Effect.fn("PoolService.addMembership")(function* (
    pool: Pool,
    agentId: string,
    role: PoolMemberRole,
    aim: string,
    until: string | null,
    at: string,
    via: PoolAutoJoinVia | null = null,
  ) {
    yield* sql`INSERT INTO pool_members (pool_id, agent_id, role, aim, joined_at, expires_at, via)
          VALUES (${pool.poolId}, ${agentId}, ${role}, ${aim}, ${at}, ${until}, ${via})
          ON CONFLICT (pool_id, agent_id) DO UPDATE SET role = excluded.role, aim = excluded.aim,
            expires_at = excluded.expires_at, via = excluded.via`;
    if (via === null)
      yield* sql`DELETE FROM pool_auto_exclusions
            WHERE pool_id = ${pool.poolId} AND agent_id = ${agentId}`;
  });

  const createRequest = Effect.fn("PoolService.createRequest")(function* (input: {
    readonly poolId: string;
    readonly agentId: string;
    readonly kind: PoolRequestKind;
    readonly requestedBy: string;
    readonly aim: string;
    readonly needs: string;
    readonly until: string | null;
    readonly at: string;
  }) {
    const requestId = yield* newId("req");
    yield* sql`INSERT INTO pool_requests (request_id, pool_id, agent_id, kind, requested_by, aim,
          needs, until, status, created_at)
          VALUES (${requestId}, ${input.poolId}, ${input.agentId}, ${input.kind},
            ${input.requestedBy}, ${input.aim}, ${input.needs}, ${input.until}, 'pending', ${input.at})`;
    return requestId;
  });

  const pendingFor = (current: State, poolId: string, agentId: string) =>
    current.requests.find(
      (request) =>
        request.status === "pending" && request.poolId === poolId && request.agentId === agentId,
    );

  const answerLine = (requestId: string) =>
    `Answer with pool_respond { "requestId": "${requestId}", "decision": "accept" | "decline" }.`;

  const createPool = Effect.fn("PoolService.createPool")(function* (
    current: State,
    input: {
      readonly name: string;
      readonly aim: string;
      readonly status: PoolStatus;
      readonly approval?: PoolApproval | undefined;
      readonly knowledgeWrite?: PoolKnowledgeWrite | undefined;
      readonly projectIds?: ReadonlyArray<ProjectId> | undefined;
      readonly createdBy: string;
    },
  ) {
    const name = normalizeName(input.name);
    if (name === undefined)
      return yield* fail(`"${input.name}" is not a valid pool name: ${NAME_RULE}.`);
    if (current.pools.some((pool) => pool.name === name))
      return yield* fail(`A pool called "${name}" already exists.`);
    const aim = input.aim.trim();
    if (aim.length === 0)
      return yield* fail("A pool needs an aim: what its members work on together.");
    const poolId = yield* newId("pool");
    yield* sql`INSERT INTO pools (pool_id, name, aim, status, approval, knowledge_write,
          project_ids_json, created_by, created_at, updated_at)
          VALUES (${poolId}, ${name}, ${aim}, ${input.status}, ${input.approval ?? "owner"},
            ${input.knowledgeWrite ?? "members"}, ${encodeProjectIds(input.projectIds ?? [])},
            ${input.createdBy}, ${current.at}, ${current.at})`;
    if (input.status === "active") yield* knowledge.ensurePool(name);
    return { poolId, name };
  });

  /** Applies a decision on a pending request by `actor`; returns what happened. */
  const decide = Effect.fn("PoolService.decide")(function* (
    current: State,
    actor: PoolActor,
    request: PoolRequest,
    decision: "accept" | "decline" | "withdraw",
    note: string | undefined,
  ) {
    const pool = current.pools.find((candidate) => candidate.poolId === request.poolId);
    if (pool === undefined) return yield* fail("That request's pool no longer exists.");
    const agent = current.agents.find((candidate) => candidate.agentId === request.agentId);
    const actorId = actorKey(actor);
    if (decision === "withdraw") {
      if (actorId !== request.requestedBy && actor.kind !== "owner")
        return yield* fail("Only whoever made a request can withdraw it.");
    } else if (request.kind === "invite") {
      if (actor.kind === "agent" && actor.agentId !== request.agentId)
        return yield* fail("Only the invited agent answers an invitation.");
    } else if (request.kind === "pool") {
      if (actor.kind !== "owner") return yield* fail("Only the owner accepts a new pool.");
    } else if (!canDecide(pool, actor, current.at)) {
      return yield* fail(
        pool.approval === "owner"
          ? `The owner decides who joins ${pool.name}; the request is waiting on the Pools page.`
          : `Only a lead of ${pool.name} or the owner decides who joins.`,
      );
    }
    const status: PoolRequestStatus =
      decision === "accept" ? "accepted" : decision === "decline" ? "declined" : "withdrawn";
    yield* sql`UPDATE pool_requests SET status = ${status}, decided_by = ${actorId},
          decision_note = ${note ?? null}, decided_at = ${current.at}
          WHERE request_id = ${request.requestId}`;
    const by = actor.kind === "owner" ? "the owner" : nameOf(current, actorId);
    const noteLine = note === undefined || note.trim() === "" ? "" : ` Note: ${note.trim()}`;
    if (status === "accepted") {
      if (request.kind === "pool") {
        yield* sql`UPDATE pools SET status = 'active', updated_at = ${current.at}
              WHERE pool_id = ${pool.poolId}`;
        yield* knowledge.ensurePool(pool.name);
        yield* addMembership(pool, request.agentId, "lead", request.aim, null, current.at);
        yield* notifyAgent(
          agent,
          `[T3 Pools] The owner accepted your new pool "${pool.name}". You are its first lead; invite members with pool_invite.${noteLine}`,
        );
        return `Pool ${pool.name} is active, with ${agent?.name ?? "its proposer"} as lead.`;
      }
      yield* addMembership(pool, request.agentId, "member", request.aim, request.until, current.at);
      if (request.kind === "join")
        yield* notifyAgent(
          agent,
          `[T3 Pools] ${by} accepted your request to join "${pool.name}". Call pool_list { "pool": "${pool.name}" } to meet the members.${noteLine}`,
        );
      else {
        const inviter = current.agents.find(
          (candidate) => candidate.agentId === request.requestedBy,
        );
        yield* notifyAgent(
          inviter,
          `[T3 Pools] ${agent?.name ?? "The agent"} joined "${pool.name}" on your invitation.`,
        );
      }
      return `${agent?.name ?? "The agent"} is now a member of ${pool.name}.`;
    }
    if (status === "declined") {
      const told =
        request.kind === "invite"
          ? current.agents.find((candidate) => candidate.agentId === request.requestedBy)
          : agent;
      yield* notifyAgent(
        told,
        request.kind === "invite"
          ? `[T3 Pools] ${agent?.name ?? "The agent"} declined the invitation to "${pool.name}".${noteLine}`
          : `[T3 Pools] ${by} declined your ${request.kind === "pool" ? "proposed pool" : "request to join"} "${pool.name}".${noteLine}`,
      );
      if (request.kind === "pool") yield* sql`DELETE FROM pools WHERE pool_id = ${pool.poolId}`;
      return `Declined.`;
    }
    if (request.kind === "invite" && actor.kind === "owner")
      yield* notifyAgent(agent, `[T3 Pools] The owner withdrew the invitation to "${pool.name}".`);
    if (request.kind === "pool") yield* sql`DELETE FROM pools WHERE pool_id = ${pool.poolId}`;
    return "Withdrawn.";
  });

  const removeMember = Effect.fn("PoolService.removeMember")(function* (
    current: State,
    pool: Pool,
    agentId: string,
    by: string,
    note?: string,
  ) {
    yield* sql`DELETE FROM pool_members WHERE pool_id = ${pool.poolId} AND agent_id = ${agentId}`;
    yield* sql`INSERT INTO pool_auto_exclusions (pool_id, agent_id, created_at)
        VALUES (${pool.poolId}, ${agentId}, ${current.at}) ON CONFLICT DO NOTHING`;
    const agent = current.agents.find((candidate) => candidate.agentId === agentId);
    const noteLine = note === undefined || note.trim() === "" ? "" : ` Note: ${note.trim()}`;
    if (by !== agentId)
      yield* notifyAgent(
        agent,
        `[T3 Pools] ${nameOf(current, by)} removed you from "${pool.name}".${noteLine}`,
      );
  });

  // ── auto-join ────────────────────────────────────────────────────────────

  const VIA_RULES: Record<PoolAutoJoinVia, string> = {
    project: "agents in its projects",
    repository: "agents in its repositories",
    machine: `agents on ${autoJoin.machine}`,
    startedBy: "threads its members start",
  };
  const VIA_AIMS: Record<Exclude<PoolAutoJoinVia, "startedBy">, string> = {
    project: "Works in one of the pool's projects.",
    repository: "Works in a checkout of one of the pool's repositories.",
    machine: `Runs on ${autoJoin.machine}.`,
  };

  const exclusions = () =>
    sql<{ readonly poolId: string; readonly agentId: string }>`SELECT pool_id AS "poolId",
        agent_id AS "agentId" FROM pool_auto_exclusions`.pipe(
      Effect.map(
        (rows): ReadonlySet<string> =>
          new Set(rows.map((row) => exclusionKey(row.poolId, row.agentId))),
      ),
    );

  const loadFacts = (current: State, pools: ReadonlyArray<Pool>) =>
    autoJoin.facts({
      threadIds: current.agents.map((agent) => agent.threadId),
      projectIds: [...new Set(pools.flatMap((pool) => pool.projectIds))],
    });

  const autoJoinInput = (
    current: State,
    facts: AutoJoin.AutoJoinFacts,
    excluded: ReadonlySet<string>,
  ): AutoJoinInput => ({
    pools: current.pools,
    agents: current.agents,
    threads: new Map(facts.threads.map((thread) => [thread.threadId, thread])),
    projectRepositories: facts.projectRepositories,
    excluded,
    nowIso: current.at,
  });

  const holdNotice = Effect.fn("PoolService.holdNotice")(function* (
    agentId: string,
    text: string,
    at: string,
  ) {
    const noticeId = yield* newId("held");
    yield* sql`INSERT INTO pool_held_notices (notice_id, agent_id, text, created_at)
          VALUES (${noticeId}, ${agentId}, ${text}, ${at})`;
    yield* sql`DELETE FROM pool_held_notices WHERE agent_id = ${agentId} AND notice_id NOT IN
          (SELECT notice_id FROM pool_held_notices WHERE agent_id = ${agentId}
            ORDER BY created_at DESC LIMIT ${MAX_HELD_PER_AGENT})`;
  });

  const joinedText = (pool: Pool, agentName: string, via: PoolAutoJoinVia) =>
    `[T3 Pools] You joined the pool "${pool.name}" by its auto-join rule (${VIA_RULES[via]}). Aim: ${pool.aim} Your agent name is ${agentName}. Call pool_list { "pool": "${pool.name}" } to meet the members and kb_search to use the pool's knowledge. Messages to all members reach you during your next turn; leave with pool_leave if the pool does not fit your work.`;

  const reconcileAutoJoin = Effect.fn("PoolService.reconcileAutoJoin")(function* () {
    const first = yield* db(state, "read the pools");
    const ruled = first.pools.some(
      (pool) => hasAutoJoin(pool.autoJoin) || pool.members.some((member) => member.via !== null),
    );
    if (!ruled) return;
    const facts = yield* loadFacts(first, first.pools);
    const done = yield* db(
      sql.withTransaction(
        Effect.gen(function* () {
          let current = yield* state;
          const excluded = yield* exclusions();
          const names = planChildNames(autoJoinInput(current, facts, excluded), facts.threads);
          for (const child of names)
            yield* registerAgent(
              current,
              ThreadId.make(child.threadId),
              child.name,
              `Started by ${child.parent}.`,
            );
          if (names.length > 0) current = yield* state;
          const plan = planMembership(autoJoinInput(current, facts, excluded));
          for (const change of plan.join) {
            const pool = current.pools.find((candidate) => candidate.poolId === change.poolId);
            const agent = current.agents.find((candidate) => candidate.agentId === change.agentId);
            if (pool === undefined || agent === undefined) continue;
            const parentThread = facts.threads.find(
              (thread) => thread.threadId === agent.threadId,
            )?.parentThreadId;
            const parent = current.agents.find((candidate) => candidate.threadId === parentThread);
            yield* addMembership(
              pool,
              agent.agentId,
              "member",
              change.via === "startedBy"
                ? `Started by ${parent?.name ?? "a member"}.`
                : VIA_AIMS[change.via],
              null,
              current.at,
              change.via,
            );
            yield* holdNotice(agent.agentId, joinedText(pool, agent.name, change.via), current.at);
          }
          for (const change of plan.leave)
            yield* sql`DELETE FROM pool_members WHERE pool_id = ${change.poolId}
                AND agent_id = ${change.agentId} AND via IS NOT NULL`;
          return { named: names.length, joined: plan.join.length, left: plan.leave.length };
        }),
      ),
      "apply the auto-join rules",
    );
    if (done.named + done.joined + done.left === 0) return;
    yield* Effect.logInfo("T3 Pools auto-join", done);
    yield* changed;
  });

  const previewAutoJoin = Effect.fn("PoolService.previewAutoJoin")(function* (
    poolId: string,
    rules: PoolAutoJoin,
  ) {
    const current = yield* db(state, "read the pools");
    const pool = yield* requirePool(current, poolId);
    const draft: Pool = { ...pool, autoJoin: rules };
    const facts = yield* loadFacts(current, [draft]);
    const excluded = yield* db(exclusions(), "read the pools");
    const input = { ...autoJoinInput(current, facts, excluded), pools: [draft] };
    const names = planChildNames(input, facts.threads);
    const agents = [
      ...current.agents,
      ...names.map((child) => ({
        agentId: `new:${child.threadId}`,
        name: child.name,
        threadId: child.threadId,
      })),
    ];
    const plan = planMembership({ ...input, agents });
    const nameOfAgent = (agentId: string) =>
      agents.find((agent) => agent.agentId === agentId)?.name ?? agentId;
    const keptOut = current.agents.filter(
      (agent) =>
        excluded.has(exclusionKey(pool.poolId, agent.agentId)) &&
        !isMember(pool, agent.agentId, current.at) &&
        matchingRule(input, draft, agent.threadId) !== null,
    );
    const lines = [
      plan.join.length === 0
        ? "Nobody joins."
        : `Joins: ${plan.join.map((change) => `${nameOfAgent(change.agentId)} (${VIA_RULES[change.via]})`).join(", ")}.`,
      plan.leave.length === 0
        ? ""
        : `Leaves: ${plan.leave.map((change) => nameOfAgent(change.agentId)).join(", ")}.`,
      names.length === 0 ? "" : `New agent names: ${names.map((child) => child.name).join(", ")}.`,
      keptOut.length === 0
        ? ""
        : `Stays out, removed or left before: ${keptOut.map((agent) => agent.name).join(", ")}. Add them on the Members tab to let them in.`,
    ];
    return lines.filter((line) => line !== "").join(" ");
  });

  const deliverHeldNotices = Effect.fn("PoolService.deliverHeldNotices")(function* () {
    const at = yield* now;
    const cutoff = DateTime.formatIso(
      DateTime.makeUnsafe(Date.parse(at) - HELD_NOTICE_DAYS * 24 * 60 * 60 * 1000),
    );
    const held = yield* db(
      Effect.gen(function* () {
        yield* sql`DELETE FROM pool_held_notices WHERE created_at < ${cutoff}`;
        return yield* sql<{
          readonly noticeId: string;
          readonly threadId: string;
          readonly text: string;
        }>`SELECT notice.notice_id AS "noticeId", agent.thread_id AS "threadId", notice.text
            FROM pool_held_notices AS notice
            JOIN pool_agents AS agent ON agent.agent_id = notice.agent_id
            ORDER BY notice.created_at`;
      }),
      "read the held pool messages",
    );
    if (held.length === 0) return;
    const running = new Set<string>(yield* autoJoin.runningThreads);
    const byThread = new Map<string, Array<(typeof held)[number]>>();
    for (const notice of held) {
      if (!running.has(notice.threadId)) continue;
      byThread.set(notice.threadId, [...(byThread.get(notice.threadId) ?? []), notice]);
    }
    for (const [threadId, notices] of byThread) {
      const joined =
        notices.length === 1
          ? (notices[0]?.text ?? "")
          : `[T3 Pools] ${notices.length} pool messages arrived while you were not working:\n\n${notices.map((notice) => notice.text).join("\n\n---\n\n")}`;
      const text =
        joined.length > HELD_NOTICE_CHARS ? `${joined.slice(0, HELD_NOTICE_CHARS - 1)}…` : joined;
      yield* threads.notify(ThreadId.make(threadId), text, "steer");
      yield* db(
        sql`DELETE FROM pool_held_notices WHERE notice_id IN
            (SELECT value FROM json_each(${encodeIds(notices.map((notice) => notice.noticeId))}))`,
        "clear the held pool messages",
      );
    }
  });

  // ── owner actions (the Pools page) ──────────────────────────────────────

  const act = Effect.fn("PoolService.act")(function* (action: PoolsAction) {
    // A restart is not pool state; its service keeps it and tells the agents.
    if (isPoolsRestartAction(action)) return yield* restart.act(action);
    // Who may use the owner's SSH keys is the gate's, too.
    if (isPoolsSshAction(action)) return yield* sshGate.act(action);
    if (action._tag === "previewAutoJoin")
      return yield* previewAutoJoin(action.poolId, action.autoJoin);
    const result = yield* db(
      sql.withTransaction(
        Effect.gen(function* () {
          const current = yield* state;
          switch (action._tag) {
            case "createPool": {
              const created = yield* createPool(current, {
                ...action,
                status: "active",
                createdBy: POOLS_OWNER,
              });
              return `Created pool ${created.name}.`;
            }
            case "updatePool": {
              const pool = yield* requirePool(current, action.poolId);
              const aim = action.aim?.trim();
              if (aim !== undefined && aim.length === 0) return yield* fail("A pool needs an aim.");
              yield* sql`UPDATE pools SET aim = COALESCE(${aim ?? null}, aim),
                  approval = COALESCE(${action.approval ?? null}, approval),
                  knowledge_write = COALESCE(${action.knowledgeWrite ?? null}, knowledge_write),
                  project_ids_json = COALESCE(${action.projectIds === undefined ? null : encodeProjectIds(action.projectIds)}, project_ids_json),
                  auto_join_json = COALESCE(${action.autoJoin === undefined ? null : encodeAutoJoin(action.autoJoin)}, auto_join_json),
                  status = COALESCE(${action.status ?? null}, status),
                  updated_at = ${current.at}
                  WHERE pool_id = ${pool.poolId}`;
              if (action.status === "active") yield* knowledge.ensurePool(pool.name);
              return `Updated pool ${pool.name}.`;
            }
            case "decideRequest": {
              const request = current.requests.find(
                (candidate) => candidate.requestId === action.requestId,
              );
              if (request === undefined || request.status !== "pending")
                return yield* fail("That request is no longer pending.");
              return yield* decide(
                current,
                OWNER,
                request,
                action.accept ? "accept" : "decline",
                action.note,
              );
            }
            case "withdrawRequest": {
              const request = current.requests.find(
                (candidate) => candidate.requestId === action.requestId,
              );
              if (request === undefined || request.status !== "pending")
                return yield* fail("That request is no longer pending.");
              return yield* decide(current, OWNER, request, "withdraw", undefined);
            }
            case "addMember": {
              const pool = yield* requirePool(current, action.poolId);
              const agent = yield* requireAgent(current, action.agentId);
              const until = normalizeUntil(action.until);
              if (until === "invalid")
                return yield* fail("`until` must be a date like 2027-01-31.");
              yield* addMembership(
                pool,
                agent.agentId,
                action.role ?? "member",
                action.aim,
                until,
                current.at,
              );
              yield* notifyAgent(
                agent,
                `[T3 Pools] The owner added you to "${pool.name}" (aim: ${pool.aim}). Your part: ${action.aim}. Call pool_list { "pool": "${pool.name}" } to meet the members.`,
              );
              return `Added ${agent.name} to ${pool.name}.`;
            }
            case "removeMember": {
              const pool = yield* requirePool(current, action.poolId);
              const agent = yield* requireAgent(current, action.agentId);
              yield* removeMember(current, pool, agent.agentId, POOLS_OWNER);
              return `Removed ${agent.name} from ${pool.name}.`;
            }
            case "setMemberRole": {
              const pool = yield* requirePool(current, action.poolId);
              const agent = yield* requireAgent(current, action.agentId);
              if (!isMember(pool, agent.agentId, current.at))
                return yield* fail(`${agent.name} is not a member of ${pool.name}.`);
              yield* sql`UPDATE pool_members SET role = ${action.role}
                  WHERE pool_id = ${pool.poolId} AND agent_id = ${agent.agentId}`;
              if (action.role === "lead")
                yield* notifyAgent(
                  agent,
                  pool.approval === "leads"
                    ? `[T3 Pools] The owner made you a lead of "${pool.name}". You now decide join requests (pool_respond) and may invite (pool_invite) and add agents (pool_add).`
                    : `[T3 Pools] The owner made you a lead of "${pool.name}". The owner still decides who joins.`,
                );
              return `${agent.name} is now ${action.role === "lead" ? "a lead" : "a member"} of ${pool.name}.`;
            }
            case "registerAgent": {
              yield* registerAgent(current, action.threadId, action.name, action.role);
              return `Named the thread's agent ${normalizeName(action.name) ?? action.name}.`;
            }
            case "updateAgent": {
              const agent = yield* requireAgent(current, action.agentId);
              if (action.name !== undefined) {
                const name = normalizeName(action.name);
                if (name === undefined)
                  return yield* fail(`"${action.name}" is not a valid agent name: ${NAME_RULE}.`);
                const owner = current.agents.find((candidate) => candidate.name === name);
                if (owner !== undefined && owner.agentId !== agent.agentId)
                  return yield* fail(`The name "${name}" belongs to another agent.`);
              }
              if (action.threadId !== undefined) {
                const holder = agentOfThread(current, action.threadId);
                if (holder !== undefined && holder.agentId !== agent.agentId)
                  return yield* fail(`That thread is already agent ${holder.name}.`);
              }
              yield* sql`UPDATE pool_agents SET
                  name = COALESCE(${action.name === undefined ? null : (normalizeName(action.name) ?? null)}, name),
                  role = COALESCE(${action.role ?? null}, role),
                  thread_id = COALESCE(${action.threadId ?? null}, thread_id),
                  updated_at = ${current.at}
                  WHERE agent_id = ${agent.agentId}`;
              return `Updated agent ${agent.name}.`;
            }
            case "removeAgent": {
              const agent = yield* requireAgent(current, action.agentId);
              yield* sql`DELETE FROM pool_members WHERE agent_id = ${agent.agentId}`;
              yield* sql`DELETE FROM pool_auto_exclusions WHERE agent_id = ${agent.agentId}`;
              yield* sql`DELETE FROM pool_held_notices WHERE agent_id = ${agent.agentId}`;
              yield* sql`UPDATE pool_requests SET status = 'withdrawn', decided_by = ${POOLS_OWNER},
                  decided_at = ${current.at} WHERE agent_id = ${agent.agentId} AND status = 'pending'`;
              yield* sql`DELETE FROM pool_agents WHERE agent_id = ${agent.agentId}`;
              return `Removed agent ${agent.name}; its thread is unchanged.`;
            }
            case "deleteKnowledge": {
              const pool = yield* requirePool(current, action.poolId);
              yield* knowledge.remove(knowledgePool(pool), action.slug, "owner");
              return `Deleted ${action.slug} from ${pool.name}'s knowledge base.`;
            }
          }
        }),
      ),
      "change the pools",
    );
    yield* changed;
    // New rules apply now, not at the next tick; a failure there does not undo the change.
    if (
      action._tag === "updatePool" &&
      (action.autoJoin !== undefined || action.projectIds !== undefined)
    )
      yield* reconcileAutoJoin().pipe(
        Effect.catch((error) =>
          Effect.logWarning("T3 Pools could not apply auto-join", { message: error.message }),
        ),
      );
    return result;
  });

  const readKnowledge = Effect.fn("PoolService.readKnowledge")(function* (
    poolId: string,
    slug: string,
  ) {
    const current = yield* db(state, "read the pools");
    const pool = yield* requirePool(current, poolId);
    return yield* knowledge.read(knowledgePool(pool), slug);
  });

  // ── agent tools ──────────────────────────────────────────────────────────

  const mutate = <A>(
    what: string,
    body: (current: State) => Effect.Effect<A, PoolsError | SqlError.SqlError>,
  ) => db(sql.withTransaction(Effect.flatMap(state, body)), what).pipe(Effect.tap(() => changed));

  const whoami = Effect.fn("PoolService.whoami")(function* (
    caller: ThreadId,
    register?: { readonly name: string; readonly role?: string | undefined },
  ) {
    if (register !== undefined)
      yield* mutate("register the agent", (current) =>
        registerAgent(current, caller, register.name, register.role),
      );
    const current = yield* db(state, "read the pools");
    const agent = agentOfThread(current, caller) ?? null;
    if (agent === null) return { agent, memberships: [], waitingOnYou: [], yourRequests: [] };
    const memberships = current.pools.flatMap((pool) =>
      pool.members
        .filter((member) => member.agentId === agent.agentId && isActive(member, current.at))
        .map((member) => ({
          pool: pool.name,
          role: member.role,
          aim: member.aim,
          expiresAt: member.expiresAt,
          via: member.via,
        })),
    );
    const pending = current.requests.filter((request) => request.status === "pending");
    const waitingOnYou = pending
      .filter((request) => {
        const pool = current.pools.find((candidate) => candidate.poolId === request.poolId);
        if (pool === undefined) return false;
        if (request.kind === "invite") return request.agentId === agent.agentId;
        return (
          request.kind === "join" &&
          canDecide(pool, { kind: "agent", agentId: agent.agentId }, current.at)
        );
      })
      .map((request) => viewRequest(current, request));
    const yourRequests = pending
      .filter((request) => request.requestedBy === agent.agentId)
      .map((request) => viewRequest(current, request));
    return { agent, memberships, waitingOnYou, yourRequests };
  });

  const listPools = Effect.fn("PoolService.listPools")(function* (caller: ThreadId, ref?: string) {
    const current = yield* db(state, "read the pools");
    const me = agentOfThread(current, caller);
    const pools =
      ref === undefined
        ? current.pools.filter((pool) => pool.status !== "archived")
        : [yield* requirePool(current, ref)];
    return yield* Effect.forEach(pools, (pool) =>
      Effect.gen(function* () {
        const active = pool.members.filter((member) => isActive(member, current.at));
        const pending = me === undefined ? undefined : pendingFor(current, pool.poolId, me.agentId);
        const youAre: PoolView["youAre"] =
          me !== undefined && isLead(pool, me.agentId, current.at)
            ? "lead"
            : me !== undefined && isMember(pool, me.agentId, current.at)
              ? "member"
              : pending?.kind === "invite"
                ? "invited"
                : pending !== undefined
                  ? "requested"
                  : "outside";
        const base: PoolView = {
          name: pool.name,
          aim: pool.aim,
          status: pool.status,
          approval: pool.approval,
          knowledgeWrite: pool.knowledgeWrite,
          projects: pool.projectIds,
          memberCount: active.length,
          leads: active
            .filter((member) => member.role === "lead")
            .map((member) => nameOf(current, member.agentId)),
          autoJoin: pool.autoJoin,
          youAre,
        };
        if (ref === undefined || (youAre !== "lead" && youAre !== "member")) return base;
        const entries = yield* knowledge
          .list(knowledgePool(pool))
          .pipe(Effect.orElseSucceed(() => []));
        return {
          ...base,
          members: active.map((member) => {
            const agent = current.agents.find((candidate) => candidate.agentId === member.agentId);
            return {
              name: agent?.name ?? member.agentId,
              role: member.role,
              agentRole: agent?.role ?? "",
              aim: member.aim,
              thread: agent?.threadId ?? "",
              threadTitle: agent?.threadTitle ?? null,
              expiresAt: member.expiresAt,
              via: member.via,
            };
          }),
          recentMessages: current.messages
            .filter((message) => message.poolId === pool.poolId)
            .slice(0, 10)
            .map((message) => ({
              from: nameOf(current, message.fromAgentId),
              to: message.toAgentId === null ? null : nameOf(current, message.toAgentId),
              text: message.text.length > 300 ? `${message.text.slice(0, 297)}…` : message.text,
              at: message.createdAt,
            })),
          knowledge: entries.map((entry) => ({
            slug: entry.slug,
            title: entry.title,
            kind: entry.kind,
          })),
        };
      }),
    );
  });

  const request = Effect.fn("PoolService.request")(function* (
    caller: ThreadId,
    input: {
      readonly pool: string;
      readonly aim: string;
      readonly needs?: string | undefined;
      readonly until?: string | undefined;
      readonly create?: boolean | undefined;
    },
  ) {
    return yield* mutate("file the request", (current) =>
      Effect.gen(function* () {
        const me = yield* requireCallerAgent(current, caller);
        const aim = input.aim.trim();
        if (aim.length === 0)
          return yield* fail("Say why: `aim` is what you would work on in the pool.");
        const until = normalizeUntil(input.until);
        if (until === "invalid") return yield* fail("`until` must be a date like 2027-01-31.");
        if (input.create === true) {
          const created = yield* createPool(current, {
            name: input.pool,
            aim,
            status: "proposed",
            createdBy: me.agentId,
          });
          const requestId = yield* createRequest({
            poolId: created.poolId,
            agentId: me.agentId,
            kind: "pool",
            requestedBy: me.agentId,
            aim,
            needs: input.needs?.trim() ?? "",
            until: null,
            at: current.at,
          });
          return `Proposed pool ${created.name}. The owner decides on the Pools page (request ${requestId}).`;
        }
        const pool = yield* requirePool(current, input.pool);
        if (pool.status !== "active") return yield* fail(`Pool ${pool.name} is ${pool.status}.`);
        if (isMember(pool, me.agentId, current.at))
          return yield* fail(`You are already a member of ${pool.name}.`);
        const pending = pendingFor(current, pool.poolId, me.agentId);
        if (pending !== undefined)
          return yield* fail(
            pending.kind === "invite"
              ? `You are already invited to ${pool.name}. ${answerLine(pending.requestId)}`
              : `Your request to join ${pool.name} is still pending (${pending.requestId}).`,
          );
        const requestId = yield* createRequest({
          poolId: pool.poolId,
          agentId: me.agentId,
          kind: "join",
          requestedBy: me.agentId,
          aim,
          needs: input.needs?.trim() ?? "",
          until,
          at: current.at,
        });
        yield* notifyDeciders(
          current,
          pool,
          `[T3 Pools] ${me.name} asks to join "${pool.name}". Aim: ${aim}${input.needs ? ` Needs: ${input.needs}` : ""}${until ? ` Until: ${until}` : ""}. ${answerLine(requestId)}`,
        );
        return pool.approval === "owner"
          ? `Asked to join ${pool.name}. The owner decides on the Pools page (request ${requestId}); you get a notice either way.`
          : `Asked to join ${pool.name}. Its leads were told (request ${requestId}); you get a notice either way.`;
      }),
    );
  });

  const invite = Effect.fn("PoolService.invite")(function* (
    caller: ThreadId,
    input: {
      readonly pool: string;
      readonly agent: string;
      readonly aim: string;
      readonly until?: string | undefined;
    },
  ) {
    return yield* mutate("send the invitation", (current) =>
      Effect.gen(function* () {
        const me = yield* requireCallerAgent(current, caller);
        const pool = yield* requirePool(current, input.pool);
        if (!canDecide(pool, { kind: "agent", agentId: me.agentId }, current.at))
          return yield* fail(
            pool.approval === "owner"
              ? `In ${pool.name} the owner decides who joins. Ask the agent to call pool_request instead, or tell the owner.`
              : `Only leads of ${pool.name} invite.`,
          );
        const agent = yield* requireAgent(current, input.agent);
        if (isMember(pool, agent.agentId, current.at))
          return yield* fail(`${agent.name} is already a member.`);
        if (pendingFor(current, pool.poolId, agent.agentId) !== undefined)
          return yield* fail(
            `${agent.name} already has a pending request or invitation for ${pool.name}.`,
          );
        const aim = input.aim.trim();
        if (aim.length === 0)
          return yield* fail("Say why: `aim` is what the agent would do in the pool.");
        const until = normalizeUntil(input.until);
        if (until === "invalid") return yield* fail("`until` must be a date like 2027-01-31.");
        const requestId = yield* createRequest({
          poolId: pool.poolId,
          agentId: agent.agentId,
          kind: "invite",
          requestedBy: me.agentId,
          aim,
          needs: "",
          until,
          at: current.at,
        });
        yield* notifyAgent(
          agent,
          `[T3 Pools] ${me.name} invites you to the pool "${pool.name}" (aim: ${pool.aim}). Your part: ${aim}${until ? ` Until: ${until}` : ""}. ${answerLine(requestId)}`,
        );
        return `Invited ${agent.name} to ${pool.name} (request ${requestId}).`;
      }),
    );
  });

  const respond = Effect.fn("PoolService.respond")(function* (
    caller: ThreadId,
    input: {
      readonly requestId: string;
      readonly decision: "accept" | "decline" | "withdraw";
      readonly note?: string | undefined;
    },
  ) {
    return yield* mutate("answer the request", (current) =>
      Effect.gen(function* () {
        const me = yield* requireCallerAgent(current, caller);
        const found = current.requests.find((candidate) => candidate.requestId === input.requestId);
        if (found === undefined || found.status !== "pending")
          return yield* fail("That request is no longer pending. Call agent_whoami for yours.");
        return yield* decide(
          current,
          { kind: "agent", agentId: me.agentId },
          found,
          input.decision,
          input.note,
        );
      }),
    );
  });

  const leave = Effect.fn("PoolService.leave")(function* (
    caller: ThreadId,
    input: {
      readonly pool: string;
      readonly agent?: string | undefined;
      readonly note?: string | undefined;
    },
  ) {
    return yield* mutate("leave the pool", (current) =>
      Effect.gen(function* () {
        const me = yield* requireCallerAgent(current, caller);
        const pool = yield* requirePool(current, input.pool);
        const target = input.agent === undefined ? me : yield* requireAgent(current, input.agent);
        if (!isMember(pool, target.agentId, current.at))
          return yield* fail(
            `${target.agentId === me.agentId ? "You are" : `${target.name} is`} not a member of ${pool.name}.`,
          );
        if (
          target.agentId !== me.agentId &&
          !canDecide(pool, { kind: "agent", agentId: me.agentId }, current.at)
        )
          return yield* fail(
            `Only the owner${pool.approval === "leads" ? " or a lead" : ""} removes members of ${pool.name}.`,
          );
        yield* removeMember(current, pool, target.agentId, me.agentId, input.note);
        const messageId = yield* newId("msg");
        yield* sql`INSERT INTO pool_messages (message_id, pool_id, from_agent_id, to_agent_id, text, created_at)
            VALUES (${messageId}, ${pool.poolId}, ${me.agentId}, NULL,
              ${target.agentId === me.agentId ? `left the pool${input.note ? `: ${input.note}` : ""}` : `removed ${target.name}${input.note ? `: ${input.note}` : ""}`},
              ${current.at})`;
        return target.agentId === me.agentId
          ? `You left ${pool.name}.`
          : `Removed ${target.name} from ${pool.name}.`;
      }),
    );
  });

  const add = Effect.fn("PoolService.add")(function* (
    caller: ThreadId,
    input: {
      readonly pool: string;
      readonly threadId: ThreadId;
      readonly name?: string | undefined;
      readonly role?: string | undefined;
      readonly aim: string;
      readonly until?: string | undefined;
    },
  ) {
    return yield* mutate("add the agent", (current) =>
      Effect.gen(function* () {
        const me = yield* requireCallerAgent(current, caller);
        const pool = yield* requirePool(current, input.pool);
        if (!canDecide(pool, { kind: "agent", agentId: me.agentId }, current.at))
          return yield* fail(
            pool.approval === "owner"
              ? `In ${pool.name} the owner decides who joins; pool_add needs the owner to set approval to leads and make you a lead.`
              : `Only leads of ${pool.name} add agents.`,
          );
        const thread = yield* threads.describe(input.threadId);
        if (thread === null) return yield* fail(`No thread ${input.threadId} exists here.`);
        let agent = agentOfThread(current, input.threadId);
        if (agent === undefined) {
          if (input.name === undefined)
            return yield* fail("That thread has no agent name yet; pass `name` to give it one.");
          const agentId = yield* registerAgent(current, input.threadId, input.name, input.role);
          agent = {
            agentId,
            name: normalizeName(input.name) ?? input.name,
            role: input.role ?? "",
            threadId: input.threadId,
            projectId: thread.projectId,
            threadTitle: thread.title,
            createdAt: current.at,
          };
        }
        const until = normalizeUntil(input.until);
        if (until === "invalid") return yield* fail("`until` must be a date like 2027-01-31.");
        yield* addMembership(pool, agent.agentId, "member", input.aim, until, current.at);
        yield* notifyAgent(
          agent,
          `[T3 Pools] ${me.name} added you to the pool "${pool.name}" (aim: ${pool.aim}). Your part: ${input.aim}. Your agent name is ${agent.name}. Call pool_list { "pool": "${pool.name}" } to meet the members; reach them with pool_send.`,
        );
        return `Added ${agent.name} to ${pool.name}.`;
      }),
    );
  });

  const planSend = Effect.fn("PoolService.planSend")(function* (
    caller: ThreadId,
    input: { readonly pool: string; readonly to?: string | undefined },
  ) {
    const current = yield* db(state, "read the pools");
    const me = yield* requireCallerAgent(current, caller);
    const pool = yield* requirePool(current, input.pool);
    if (!isMember(pool, me.agentId, current.at))
      return yield* fail(`You are not a member of ${pool.name}. Ask to join with pool_request.`);
    const members = pool.members.filter(
      (member) => isActive(member, current.at) && member.agentId !== me.agentId,
    );
    const memberAgents = members.flatMap((member) => {
      const agent = current.agents.find((candidate) => candidate.agentId === member.agentId);
      return agent === undefined ? [] : [{ agent, auto: member.via !== null }];
    });
    let targets: ReadonlyArray<PoolAgent>;
    let held: ReadonlyArray<PoolAgent> = [];
    if (input.to === undefined) {
      // Members who joined by a rule are not woken for a message to all.
      targets = memberAgents.filter((entry) => !entry.auto).map((entry) => entry.agent);
      held = memberAgents.filter((entry) => entry.auto).map((entry) => entry.agent);
    } else {
      const target = memberAgents.find(
        (entry) => entry.agent.name === input.to?.trim().toLowerCase(),
      );
      if (target === undefined)
        return yield* fail(
          `${input.to} is not another member of ${pool.name}. Call pool_list { "pool": "${pool.name}" }.`,
        );
      targets = [target.agent];
    }
    if (targets.length + held.length === 0)
      return yield* fail(`${pool.name} has no other members yet.`);
    const role = me.role.trim() === "" ? "" : ` (${me.role.trim()})`;
    return {
      pool: pool.name,
      from: me,
      targets,
      held,
      header: `[pool ${pool.name} · from ${me.name}${role}${input.to === undefined ? " · to all members" : ""}] Reply with pool_send { "pool": "${pool.name}", "to": "${me.name}" }.`,
    };
  });

  const recordSend = Effect.fn("PoolService.recordSend")(function* (
    plan: SendPlan,
    delivered: ReadonlyArray<PoolAgent>,
    text: string,
  ) {
    if (delivered.length + plan.held.length === 0) return;
    yield* db(
      Effect.gen(function* () {
        const current = yield* state;
        const pool = yield* requirePool(current, plan.pool);
        for (const agent of plan.held)
          yield* holdNotice(agent.agentId, `${plan.header}\n\n${text}`, current.at);
        const messageId = yield* newId("msg");
        const to =
          delivered.length === 1 && plan.targets.length === 1 && plan.held.length === 0
            ? (delivered[0]?.agentId ?? null)
            : null;
        yield* sql`INSERT INTO pool_messages (message_id, pool_id, from_agent_id, to_agent_id, text, created_at)
            VALUES (${messageId}, ${pool.poolId}, ${plan.from.agentId}, ${to},
              ${text.slice(0, MESSAGE_LOG_CHARS)}, ${current.at})`;
        yield* sql`DELETE FROM pool_messages WHERE message_id NOT IN
            (SELECT message_id FROM pool_messages ORDER BY created_at DESC LIMIT 5000)`;
      }),
      "record the message",
    );
    yield* changed;
  });

  const memberPools = (current: State, agentId: string) =>
    current.pools.filter((pool) => pool.status === "active" && isMember(pool, agentId, current.at));

  const searchKnowledge = Effect.fn("PoolService.searchKnowledge")(function* (
    caller: ThreadId,
    input: { readonly query: string; readonly pool?: string | undefined },
  ) {
    const current = yield* db(state, "read the pools");
    const me = yield* requireCallerAgent(current, caller);
    let pools = memberPools(current, me.agentId);
    if (input.pool !== undefined) {
      const pool = yield* requirePool(current, input.pool);
      if (!isMember(pool, me.agentId, current.at))
        return yield* fail(`Only members read ${pool.name}'s knowledge base.`);
      pools = [pool];
    }
    if (pools.length === 0)
      return yield* fail("You are in no pool yet; join one to read its knowledge base.");
    return yield* knowledge.search(pools.map(knowledgePool), input.query, 10);
  });

  const readKnowledgeAsAgent = Effect.fn("PoolService.readKnowledgeAsAgent")(function* (
    caller: ThreadId,
    input: { readonly pool: string; readonly slug: string },
  ) {
    const current = yield* db(state, "read the pools");
    const me = yield* requireCallerAgent(current, caller);
    const pool = yield* requirePool(current, input.pool);
    if (!isMember(pool, me.agentId, current.at))
      return yield* fail(`Only members read ${pool.name}'s knowledge base.`);
    return yield* knowledge.read(knowledgePool(pool), input.slug);
  });

  const writeKnowledge = Effect.fn("PoolService.writeKnowledge")(function* (
    caller: ThreadId,
    input: {
      readonly pool: string;
      readonly slug?: string | undefined;
      readonly title: string;
      readonly kind?: PoolKnowledgeKind | undefined;
      readonly tags?: ReadonlyArray<string> | undefined;
      readonly body: string;
    },
  ) {
    const current = yield* db(state, "read the pools");
    const me = yield* requireCallerAgent(current, caller);
    const pool = yield* requirePool(current, input.pool);
    if (!canWriteKnowledge(pool, { kind: "agent", agentId: me.agentId }, current.at))
      return yield* fail(
        pool.knowledgeWrite === "owner"
          ? `Only the owner writes ${pool.name}'s knowledge base; send your note to a lead instead.`
          : `Only ${pool.knowledgeWrite} of ${pool.name} write its knowledge base.`,
      );
    if (input.title.trim().length === 0 || input.body.trim().length === 0)
      return yield* fail("An entry needs a title and a body.");
    const result = yield* knowledge.write({
      poolId: pool.poolId,
      poolName: pool.name,
      slug: input.slug,
      title: input.title,
      kind: input.kind ?? "lesson",
      tags: input.tags ?? [],
      body: input.body,
      author: me.name,
    });
    yield* changed;
    return result;
  });

  return PoolService.of({
    subscribe,
    snapshot,
    act,
    readKnowledge,
    whoami,
    listPools,
    request,
    invite,
    respond,
    leave,
    add,
    planSend,
    recordSend,
    reconcileAutoJoin,
    deliverHeldNotices,
    searchKnowledge,
    readKnowledgeAsAgent,
    writeKnowledge,
  });
});

/** `pools.sqlite` next to T3's own database, with a private SQL client. */
export const layer = Layer.effect(
  PoolService,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const context = yield* Layer.build(
      NodeSqliteClient.layer({ filename: path.join(config.stateDir, "pools.sqlite") }),
    );
    return yield* make(Context.get(context, SqlClient.SqlClient));
  }),
).pipe(Layer.provide(PoolKnowledge.layer));

/** Applies the auto-join rules and hands held messages to running turns, every few seconds. */
export const layerAutoJoinDaemon = Layer.effectDiscard(
  Effect.gen(function* () {
    const pools = yield* PoolService;
    yield* Effect.all([pools.reconcileAutoJoin(), pools.deliverHeldNotices()], {
      discard: true,
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("T3 Pools auto-join failed", { cause })),
      Effect.andThen(Effect.sleep(AUTO_JOIN_TICK)),
      Effect.forever,
      forkParked,
    );
  }),
);
