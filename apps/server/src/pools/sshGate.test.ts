// oxlint-disable effecttsgo/node-builtin-import -- drives the real OpenSSH tools against the gate's socket
// Fork: agent pools. The SSH gate's protocol, rules and socket; the socket against a real ssh-agent
// holding a throwaway key.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  AgentMessage,
  encodeFrame,
  fingerprint,
  FrameReader,
  FrameTooLarge,
  parseIdentities,
  parseSessionBind,
  SESSION_BIND,
  signRequestKey,
} from "./sshAgentProtocol.ts";
import { type GateHooks, GateInUse, listenGate, listIdentities } from "./sshGateProxy.ts";
import {
  activeGrant,
  callerFor,
  classifyPeer,
  controlGroupPath,
  hostsForKey,
  peerFromSs,
  systemdUnescape,
} from "./sshGateRules.ts";

const sshString = (value: Buffer | string) => {
  const bytes = typeof value === "string" ? Buffer.from(value) : value;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
};
const uint32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};
const keyBlob = Buffer.concat([sshString("ssh-ed25519"), sshString(Buffer.alloc(32, 7))]);

describe("ssh-agent protocol", () => {
  it("splits frames across and within chunks", () => {
    const reader = new FrameReader();
    const one = encodeFrame(Buffer.from([AgentMessage.requestIdentities]));
    const two = encodeFrame(Buffer.from([AgentMessage.success, 1, 2]));
    const joined = Buffer.concat([one, two]);
    expect(reader.push(joined.subarray(0, 3))).toEqual([]);
    const frames = reader.push(joined.subarray(3));
    expect(frames.map((frame) => [...frame])).toEqual([[11], [6, 1, 2]]);
  });

  it("refuses oversized frames", () => {
    expect(() => new FrameReader().push(uint32(10_000_000))).toThrow(FrameTooLarge);
  });

  it("reads identities, sign requests and session binds", () => {
    const answer = Buffer.concat([
      Buffer.from([AgentMessage.identitiesAnswer]),
      uint32(1),
      sshString(keyBlob),
      sshString("fentas@itas"),
    ]);
    const keys = parseIdentities(answer);
    expect(keys?.map((key) => [key.type, key.comment, key.fingerprint])).toEqual([
      ["ssh-ed25519", "fentas@itas", fingerprint(keyBlob)],
    ]);
    expect(parseIdentities(answer.subarray(0, 8))).toBeNull();

    const sign = Buffer.concat([
      Buffer.from([AgentMessage.signRequest]),
      sshString(keyBlob),
      sshString("data"),
      uint32(0),
    ]);
    expect(signRequestKey(sign)?.equals(keyBlob)).toBe(true);

    const bind = Buffer.concat([
      Buffer.from([AgentMessage.extension]),
      sshString(SESSION_BIND),
      sshString(keyBlob),
      sshString("session"),
      sshString("signature"),
      Buffer.from([1]),
    ]);
    expect(parseSessionBind(bind)).toEqual({ hostKey: keyBlob, forwarding: true });
  });
});

describe("ssh gate rules", () => {
  const facts = {
    ownControlGroup: "/user.slice/app.slice/app-t3-pools-1.service",
    scopes: [
      { path: "/agents/t3code-claude-0cfd5140.scope", threadId: "thread-1", agent: "claude" },
      { path: "/agents/t3code-codex-11112222.scope", threadId: undefined, agent: "codex" },
      { path: "/agents/t3code-terminal-33334444.scope", threadId: undefined, agent: "terminal" },
    ],
  };

  it("tells callers apart by their scope", () => {
    expect(controlGroupPath("0::/agents/t3code-claude-0cfd5140.scope\n")).toBe(
      "/agents/t3code-claude-0cfd5140.scope",
    );
    expect(classifyPeer(facts.ownControlGroup, "git", facts)).toEqual({
      kind: "owner",
      why: "server",
    });
    expect(classifyPeer("/agents/t3code-terminal-33334444.scope", "ssh", facts).kind).toBe("owner");
    expect(classifyPeer("/agents/t3code-claude-0cfd5140.scope", "ssh", facts)).toEqual({
      kind: "thread",
      threadId: "thread-1",
      agent: "claude",
    });
    expect(classifyPeer("/agents/t3code-codex-11112222.scope", "ssh", facts)).toEqual({
      kind: "shared",
      agent: "codex",
    });
    expect(
      classifyPeer(
        "/app.slice/app-herdr.slice/herdr-pane-kubehz\\x2dcluster-4242.scope",
        "ssh",
        facts,
      ),
    ).toEqual({ kind: "herdr", folder: "kubehz-cluster" });
    expect(classifyPeer("/app.slice/foot.scope", "ssh", facts)).toEqual({
      kind: "other",
      name: "ssh",
    });
    expect(classifyPeer(null, null, facts)).toEqual({ kind: "other", name: "unknown process" });
    expect(systemdUnescape("a\\x2db\\x2fc")).toBe("a-b/c");
  });

  it("gives agents grants that follow them and threads their own", () => {
    const agents = [{ agentId: "a1", name: "ut-buddy", threadId: "thread-1" }];
    expect(
      callerFor(
        { kind: "thread", threadId: "thread-1", agent: "claude" },
        { agents, threadTitle: null },
      ),
    ).toEqual({ subject: "agent:a1", label: "ut-buddy", threadId: "thread-1" });
    expect(
      callerFor(
        { kind: "thread", threadId: "thread-2", agent: "claude" },
        { agents, threadTitle: "Fix CI" },
      ),
    ).toEqual({ subject: "thread:thread-2", label: "Fix CI", threadId: "thread-2" });
    expect(callerFor({ kind: "herdr", folder: "ops" }, { agents, threadTitle: null }).subject).toBe(
      "herdr:ops",
    );
  });

  it("honours a grant until it expires", () => {
    const grants = [
      { subject: "agent:a1", fingerprint: "SHA256:k", expiresAt: "2026-12-31T16:00:00.000Z" },
      { subject: "herdr:ops", fingerprint: "SHA256:k", expiresAt: null },
    ];
    const at = (iso: string) => Date.parse(iso);
    expect(activeGrant(grants, "agent:a1", "SHA256:k", at("2026-12-31T15:59:00Z"))).toBeDefined();
    expect(activeGrant(grants, "agent:a1", "SHA256:k", at("2026-12-31T16:00:01Z"))).toBeUndefined();
    expect(
      activeGrant(grants, "agent:a1", "SHA256:other", at("2026-12-31T12:00:00Z")),
    ).toBeUndefined();
    expect(activeGrant(grants, "herdr:ops", "SHA256:k", at("2099-01-01T00:00:00Z"))).toBeDefined();
  });

  it("names the host from known_hosts", () => {
    const key = keyBlob.toString("base64");
    const knownHosts = [
      "# comment",
      `github.com,140.82.121.4 ssh-ed25519 ${key}`,
      `[git.example.org]:2222 ssh-ed25519 ${key}`,
      `|1|hashed= ssh-ed25519 ${key}`,
      `@revoked bad.example ssh-ed25519 ${key}`,
      "other.example ssh-ed25519 AAAA",
    ].join("\n");
    expect(hostsForKey(knownHosts, keyBlob)).toEqual([
      "github.com",
      "140.82.121.4",
      "git.example.org:2222",
    ]);
  });

  it("finds the process on the other end in ss output", () => {
    const output = [
      'u_str ESTAB 0 0 /run/user/1000/t3-pools/ssh-gate.sock 500 * 600 users:(("node",pid=10,fd=30))',
      'u_str ESTAB 0 0 * 600 * 500 users:(("ssh",pid=4242,fd=3))',
      'u_str ESTAB 0 0 * 700 * 800 users:(("other",pid=1,fd=3))',
    ].join("\n");
    expect(peerFromSs(output, 500)).toEqual({ pid: 4242, command: "ssh" });
    expect(peerFromSs(output, 999)).toBeNull();
  });
});

const hasOpenSsh = ["ssh-agent", "ssh-add", "ssh-keygen"].every(
  (tool) => NodeChildProcess.spawnSync("sh", ["-c", `command -v ${tool}`]).status === 0,
);

describe.skipIf(!hasOpenSsh)("ssh gate socket", () => {
  // Socket paths must stay short (108 bytes), so not under the test temp folder.
  const base = process.env.XDG_RUNTIME_DIR ?? "/tmp";
  let dir = "";
  let agentPid: number | undefined;
  const allow = { sign: false, manage: false };
  const asked: Array<string> = [];
  const hooks: GateHooks = {
    allowSign: async (connection, key) => {
      asked.push(`${fingerprint(key)} bound=${connection.bind !== null}`);
      return allow.sign;
    },
    allowManage: async () => allow.manage,
  };
  let close: (() => Promise<void>) | undefined;

  // The gate runs in this process, so the tools must not block it.
  const run = (command: string, args: ReadonlyArray<string>, socket: string) =>
    new Promise<{ readonly status: number | null; readonly stdout: string }>((resolve) => {
      const child = NodeChildProcess.spawn(command, args, {
        env: { ...process.env, SSH_AUTH_SOCK: socket, SSH_ASKPASS: "", DISPLAY: "" },
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 20_000,
      });
      let stdout = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.on("close", (status) => resolve({ status, stdout }));
    });

  beforeAll(async () => {
    dir = NodeFS.mkdtempSync(NodePath.join(base, "t3g-"));
    await run(
      "ssh-keygen",
      ["-q", "-t", "ed25519", "-N", "", "-C", "gate-test", "-f", `${dir}/k`],
      "",
    );
    // Without -D the agent forks once its socket listens, and prints its pid.
    const started = await run("ssh-agent", ["-s", "-a", `${dir}/a.sock`], "");
    agentPid = Number(/SSH_AGENT_PID=(\d+)/.exec(started.stdout)?.[1]);
    const gate = await listenGate({
      socketPath: `${dir}/gate/ssh-gate.sock`,
      upstreamPath: `${dir}/a.sock`,
      hooks,
    });
    close = gate.close;
  });

  afterAll(async () => {
    await close?.();
    if (agentPid !== undefined && Number.isInteger(agentPid)) process.kill(agentPid);
    if (dir !== "") NodeFS.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps callers from adding keys unless the gate allows it", async () => {
    const gate = `${dir}/gate/ssh-gate.sock`;
    expect(NodeFS.statSync(gate).mode & 0o777).toBe(0o600);
    expect(NodeFS.statSync(`${dir}/gate`).mode & 0o777).toBe(0o700);
    expect((await run("ssh-add", [`${dir}/k`], gate)).status).not.toBe(0);
    allow.manage = true;
    expect((await run("ssh-add", [`${dir}/k`], gate)).status).toBe(0);
    allow.manage = false;
    expect((await run("ssh-add", ["-D"], gate)).status).not.toBe(0);
    expect((await run("ssh-add", ["-l"], gate)).stdout).toContain("gate-test");
  });

  it("signs only what the gate allows", async () => {
    const gate = `${dir}/gate/ssh-gate.sock`;
    NodeFS.writeFileSync(`${dir}/message`, "hello");
    const sign = () =>
      run("ssh-keygen", ["-Y", "sign", "-f", `${dir}/k.pub`, "-n", "file", `${dir}/message`], gate);
    allow.sign = false;
    expect((await sign()).status).not.toBe(0);
    expect(NodeFS.existsSync(`${dir}/message.sig`)).toBe(false);
    allow.sign = true;
    expect((await sign()).status).toBe(0);
    expect(NodeFS.existsSync(`${dir}/message.sig`)).toBe(true);
    const keys = await listIdentities(`${dir}/a.sock`);
    expect(asked.at(-1)?.startsWith(keys?.[0]?.fingerprint ?? "none")).toBe(true);
    expect(keys?.map((key) => key.comment)).toEqual(["gate-test"]);
  });

  it("leaves a live gate alone and reports an agent that is gone", async () => {
    await expect(
      listenGate({ socketPath: `${dir}/gate/ssh-gate.sock`, upstreamPath: `${dir}/a.sock`, hooks }),
    ).rejects.toBeInstanceOf(GateInUse);
    expect(await listIdentities(`${dir}/missing.sock`)).toBeNull();
  });
});
