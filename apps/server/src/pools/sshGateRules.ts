// Fork: agent pools. Pure rules of the SSH gate: who a caller is, from the systemd scope its process
// runs in, and whether a grant lets it use a key.
import type { PoolsSshDuration } from "@t3tools/contracts/pools";

/** Who is on the other end of a gate connection. */
export type GatePeer =
  /** T3 Pools itself, or a terminal the owner opened in it. */
  | { readonly kind: "owner"; readonly why: "server" | "terminal" }
  /** An agent process that serves one T3 thread. */
  | { readonly kind: "thread"; readonly threadId: string; readonly agent: string }
  /** An agent process that serves several T3 threads, such as Codex. */
  | { readonly kind: "shared"; readonly agent: string }
  | { readonly kind: "herdr"; readonly folder: string }
  | { readonly kind: "other"; readonly name: string };

export interface PeerFacts {
  /** The server's own cgroup, as `/proc/self/cgroup` names it. */
  readonly ownControlGroup: string;
  readonly scopes: ReadonlyArray<{
    readonly path: string;
    readonly threadId: string | undefined;
    readonly agent: string;
  }>;
}

/** The cgroup path in a `/proc/<pid>/cgroup` file (cgroup v2: `0::/path`). */
export const controlGroupPath = (file: string): string | null => {
  const line = file.split("\n").find((entry) => entry.startsWith("0::"));
  return line === undefined ? null : line.slice(3).trim();
};

/** Undoes `systemd-escape`: `kubehz\x2dcluster` → `kubehz-cluster`. */
export const systemdUnescape = (name: string): string =>
  name.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

const within = (path: string, parent: string) => path === parent || path.startsWith(`${parent}/`);

export const classifyPeer = (
  controlGroup: string | null,
  command: string | null,
  facts: PeerFacts,
): GatePeer => {
  const fallback: GatePeer = { kind: "other", name: command ?? "unknown process" };
  if (controlGroup === null) return fallback;
  if (controlGroup === facts.ownControlGroup) return { kind: "owner", why: "server" };
  const scope = facts.scopes.find((entry) => within(controlGroup, entry.path));
  if (scope !== undefined) {
    if (scope.agent === "terminal") return { kind: "owner", why: "terminal" };
    return scope.threadId === undefined
      ? { kind: "shared", agent: scope.agent }
      : { kind: "thread", threadId: scope.threadId, agent: scope.agent };
  }
  const unit = controlGroup.split("/").pop() ?? "";
  const pane = /^herdr-pane-(.+)-\d+\.scope$/.exec(unit);
  if (pane?.[1] !== undefined) return { kind: "herdr", folder: systemdUnescape(pane[1]) };
  return fallback;
};

export interface GateCaller {
  readonly subject: string;
  readonly label: string;
  readonly threadId: string | null;
}

export interface CallerFacts {
  readonly agents: ReadonlyArray<{
    readonly agentId: string;
    readonly name: string;
    readonly threadId: string;
  }>;
  readonly threadTitle: string | null;
}

/** Grants follow an agent from thread to thread; a thread without an agent name holds its own. */
export const callerFor = (
  peer: Exclude<GatePeer, { kind: "owner" }>,
  facts: CallerFacts,
): GateCaller => {
  switch (peer.kind) {
    case "thread": {
      const agent = facts.agents.find((entry) => entry.threadId === peer.threadId);
      return agent !== undefined
        ? { subject: `agent:${agent.agentId}`, label: agent.name, threadId: peer.threadId }
        : {
            subject: `thread:${peer.threadId}`,
            label: facts.threadTitle ?? `${peer.agent} thread`,
            threadId: peer.threadId,
          };
    }
    case "shared":
      return {
        subject: `shared:${peer.agent}`,
        label: `${peer.agent} (all its threads)`,
        threadId: null,
      };
    case "herdr":
      return { subject: `herdr:${peer.folder}`, label: `herdr · ${peer.folder}`, threadId: null };
    case "other":
      return { subject: `process:${peer.name}`, label: peer.name, threadId: null };
  }
};

export interface GrantRow {
  readonly subject: string;
  readonly fingerprint: string;
  readonly expiresAt: string | null;
}

export const isActive = (grant: Pick<GrantRow, "expiresAt">, nowMs: number) =>
  grant.expiresAt === null || Date.parse(grant.expiresAt) > nowMs;

export const activeGrant = <G extends GrantRow>(
  grants: ReadonlyArray<G>,
  subject: string,
  keyFingerprint: string,
  nowMs: number,
): G | undefined =>
  grants.find(
    (grant) =>
      grant.subject === subject && grant.fingerprint === keyFingerprint && isActive(grant, nowMs),
  );

export const DURATION_MS: Record<Exclude<PoolsSshDuration, "once">, number | null> = {
  "4h": 4 * 60 * 60_000,
  untilRevoked: null,
};

/** How long a signature waits for the owner before the gate refuses it. */
export const REQUEST_WAIT_MS = 2 * 60_000;

/**
 * The host names known_hosts lists for a host key. Hashed entries cannot be read back, and
 * revoked or CA lines name no single host.
 */
export const hostsForKey = (knownHosts: string, hostKey: Buffer): ReadonlyArray<string> => {
  const wanted = hostKey.toString("base64");
  const hosts: Array<string> = [];
  for (const raw of knownHosts.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("@")) continue;
    const [names, , key] = line.split(/\s+/);
    if (names === undefined || key !== wanted || names.startsWith("|")) continue;
    for (const name of names.split(",")) {
      const host = name.replace(/^\[(.+)\]:(\d+)$/, "$1:$2");
      if (!host.startsWith("!") && !hosts.includes(host)) hosts.push(host);
    }
  }
  return hosts;
};

/**
 * The process on the other end of a Unix socket, from `ss -xpH` output: the row whose peer is our
 * end (`inode`), and the first process holding it.
 */
export const peerFromSs = (
  output: string,
  inode: number,
): { readonly pid: number; readonly command: string } | null => {
  for (const line of output.split("\n")) {
    const columns = line.trim().split(/\s+/);
    // Netid State Recv-Q Send-Q Local Port Peer Port Process
    if (columns.length < 8 || columns[7] !== String(inode) || columns[5] === String(inode))
      continue;
    const match = /\("([^"]*)",pid=(\d+)/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      return { pid: Number(match[2]), command: match[1] };
    }
  }
  return null;
};
