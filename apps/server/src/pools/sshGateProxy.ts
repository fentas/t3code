// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/extends-native-error -- a Unix socket server below the Effect runtime: Node sockets, their file descriptors and timers
// Fork: agent pools. The SSH gate's socket. It passes ssh-agent messages on to the owner's agent,
// asks the gate before every signature, and refuses messages that change what the agent holds
// unless the owner's own processes send them.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import {
  AgentMessage,
  type AgentKey,
  encodeFrame,
  extensionName,
  FAILURE_FRAME,
  FrameReader,
  MANAGE_MESSAGES,
  parseIdentities,
  parseSessionBind,
  REQUEST_IDENTITIES_FRAME,
  type SessionBind,
  signRequestKey,
} from "./sshAgentProtocol.ts";

/** A confirm-constrained key waits for the owner's click in the agent's own dialog. */
const UPSTREAM_TIMEOUT_MS = 2 * 60_000;
const LIVE_CHECK_MS = 1_000;

export interface GateConnection {
  /** The inode of the gate's end, to find the process on the other end. */
  readonly inode: number | null;
  /** The server this connection last bound itself to. */
  readonly bind: SessionBind | null;
}

export interface GateHooks {
  /** May the caller have a signature from this key? It may wait for the owner. */
  readonly allowSign: (connection: GateConnection, key: Buffer) => Promise<boolean>;
  /** May the caller add, remove or lock keys? */
  readonly allowManage: (connection: GateConnection) => Promise<boolean>;
}

export class GateInUse extends Error {}

/** One connection to the owner's agent, answering one request at a time. */
class Upstream {
  private readonly reader = new FrameReader();
  private readonly socket: NodeNet.Socket;
  private waiting: { resolve: (frame: Buffer) => void; reject: (error: Error) => void } | null =
    null;

  private constructor(socket: NodeNet.Socket) {
    this.socket = socket;
    socket.on("data", (chunk) => {
      try {
        for (const frame of this.reader.push(chunk)) this.settle(null, frame);
      } catch (error) {
        this.settle(error instanceof Error ? error : new Error(String(error)), null);
        socket.destroy();
      }
    });
    socket.on("error", (error) => this.settle(error, null));
    socket.on("close", () => this.settle(new Error("the ssh-agent closed the connection"), null));
  }

  static connect(path: string): Promise<Upstream> {
    return new Promise((resolve, reject) => {
      const socket = NodeNet.createConnection(path);
      socket.once("connect", () => resolve(new Upstream(socket)));
      socket.once("error", reject);
    });
  }

  private settle(error: Error | null, frame: Buffer | null) {
    const waiting = this.waiting;
    this.waiting = null;
    if (waiting === null) return;
    if (frame !== null) waiting.resolve(frame);
    else waiting.reject(error ?? new Error("no answer"));
  }

  /** Sends one frame and resolves with the answer's payload. */
  request(frame: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.settle(new Error("the ssh-agent did not answer"), null);
        this.socket.destroy();
      }, UPSTREAM_TIMEOUT_MS);
      this.waiting = {
        resolve: (payload) => {
          clearTimeout(timer);
          resolve(payload);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      this.socket.write(frame);
    });
  }

  close() {
    this.socket.destroy();
  }
}

const socketInode = (socket: NodeNet.Socket): number | null => {
  // Node keeps the file descriptor on the handle; its inode names this end in `ss`.
  const fd = (socket as unknown as { readonly _handle?: { readonly fd?: number } })._handle?.fd;
  if (typeof fd !== "number" || fd < 0) return null;
  try {
    return NodeFS.fstatSync(fd).ino;
  } catch {
    return null;
  }
};

const serve = (client: NodeNet.Socket, upstreamPath: string, hooks: GateHooks) => {
  const reader = new FrameReader();
  let bind: SessionBind | null = null;
  const connection: GateConnection = {
    inode: socketInode(client),
    get bind() {
      return bind;
    },
  };
  let upstream: Promise<Upstream> | null = null;
  const forward = async (payload: Buffer) => {
    upstream ??= Upstream.connect(upstreamPath);
    return encodeFrame(await (await upstream).request(encodeFrame(payload)));
  };

  const answer = async (payload: Buffer): Promise<Buffer> => {
    const type = payload[0];
    if (type === AgentMessage.requestIdentities) return forward(payload);
    if (type === AgentMessage.signRequest) {
      const key = signRequestKey(payload);
      return key !== null && (await hooks.allowSign(connection, key))
        ? forward(payload)
        : FAILURE_FRAME;
    }
    if (type === AgentMessage.extension) {
      const bound = parseSessionBind(payload);
      if (bound !== null) {
        const reply = await forward(payload);
        bind = bound;
        return reply;
      }
      // Other extensions could reveal or change what the agent holds; `query` only lists them.
      return extensionName(payload) === "query" ? forward(payload) : FAILURE_FRAME;
    }
    if (type !== undefined && MANAGE_MESSAGES.has(type)) {
      return (await hooks.allowManage(connection)) ? forward(payload) : FAILURE_FRAME;
    }
    return FAILURE_FRAME;
  };

  // The protocol answers in order, so the next message waits for the one before.
  let queue: Promise<void> = Promise.resolve();
  client.on("data", (chunk) => {
    let frames: ReadonlyArray<Buffer>;
    try {
      frames = reader.push(chunk);
    } catch {
      client.destroy();
      return;
    }
    for (const payload of frames) {
      queue = queue
        .then(() => answer(payload))
        .catch(() => FAILURE_FRAME)
        .then((reply) => {
          if (!client.destroyed) client.write(reply);
        });
    }
  });
  client.on("error", () => client.destroy());
  client.on("close", () => {
    void upstream?.then(
      (open) => open.close(),
      () => undefined,
    );
  });
};

/** Whether something answers on the socket at `path`. */
const socketIsLive = (path: string): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = NodeNet.createConnection(path);
    const done = (live: boolean) => {
      socket.destroy();
      resolve(live);
    };
    socket.setTimeout(LIVE_CHECK_MS, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

export interface GateServer {
  readonly close: () => Promise<void>;
}

/** Listens on `socketPath` (mode 0600, in a 0700 folder). A live gate there is left alone. */
export const listenGate = async (options: {
  readonly socketPath: string;
  readonly upstreamPath: string;
  readonly hooks: GateHooks;
}): Promise<GateServer> => {
  const folder = NodePath.dirname(options.socketPath);
  NodeFS.mkdirSync(folder, { recursive: true, mode: 0o700 });
  NodeFS.chmodSync(folder, 0o700);
  if (NodeFS.existsSync(options.socketPath)) {
    if (await socketIsLive(options.socketPath)) {
      throw new GateInUse(`another process serves ${options.socketPath}`);
    }
    NodeFS.rmSync(options.socketPath, { force: true });
  }
  const server = NodeNet.createServer((client) =>
    serve(client, options.upstreamPath, options.hooks),
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.socketPath, () => {
      server.off("error", reject);
      resolve();
    });
  });
  NodeFS.chmodSync(options.socketPath, 0o600);
  const inode = NodeFS.statSync(options.socketPath).ino;
  return {
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        // Leave a socket that a newer gate put there.
        try {
          if (NodeFS.statSync(options.socketPath).ino === inode) NodeFS.rmSync(options.socketPath);
        } catch {
          // Already gone.
        }
      }),
  };
};

/** The keys the owner's agent holds; null when it does not answer. */
export const listIdentities = async (
  upstreamPath: string,
): Promise<ReadonlyArray<AgentKey> | null> => {
  let upstream: Upstream | null = null;
  try {
    upstream = await Upstream.connect(upstreamPath);
    return parseIdentities(await upstream.request(REQUEST_IDENTITIES_FRAME));
  } catch {
    return null;
  } finally {
    upstream?.close();
  }
};
