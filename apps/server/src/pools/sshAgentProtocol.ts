// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/extends-native-error -- a synchronous codec the socket server calls; fingerprints are plain sha256 digests
// Fork: agent pools. The parts of the ssh-agent protocol (draft-ietf-sshm-ssh-agent) that the SSH
// gate reads. Every message is a frame: a uint32 length, then a type byte and its contents.
import * as NodeCrypto from "node:crypto";

export const AgentMessage = {
  failure: 5,
  success: 6,
  requestIdentities: 11,
  identitiesAnswer: 12,
  signRequest: 13,
  signResponse: 14,
  addIdentity: 17,
  removeIdentity: 18,
  removeAllIdentities: 19,
  addSmartcardKey: 20,
  removeSmartcardKey: 21,
  lock: 22,
  unlock: 23,
  addIdConstrained: 25,
  addSmartcardKeyConstrained: 26,
  extension: 27,
} as const;

/** Messages that change what the agent holds. Only the owner's own processes may send them. */
export const MANAGE_MESSAGES: ReadonlySet<number> = new Set([
  AgentMessage.addIdentity,
  AgentMessage.removeIdentity,
  AgentMessage.removeAllIdentities,
  AgentMessage.addSmartcardKey,
  AgentMessage.removeSmartcardKey,
  AgentMessage.lock,
  AgentMessage.unlock,
  AgentMessage.addIdConstrained,
  AgentMessage.addSmartcardKeyConstrained,
]);

/** OpenSSH's own agent refuses bigger messages too. */
const MAX_FRAME_BYTES = 256 * 1024;

export class FrameTooLarge extends Error {}

/** Collects bytes from a stream and hands back whole frames, without their length prefix. */
export class FrameReader {
  private buffered: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): ReadonlyArray<Buffer> {
    this.buffered = this.buffered.length === 0 ? chunk : Buffer.concat([this.buffered, chunk]);
    const frames: Array<Buffer> = [];
    while (this.buffered.length >= 4) {
      const length = this.buffered.readUInt32BE(0);
      if (length === 0 || length > MAX_FRAME_BYTES)
        throw new FrameTooLarge(`frame of ${length} bytes`);
      if (this.buffered.length < 4 + length) break;
      frames.push(this.buffered.subarray(4, 4 + length));
      this.buffered = this.buffered.subarray(4 + length);
    }
    return frames;
  }
}

export const encodeFrame = (payload: Buffer): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length);
  return Buffer.concat([length, payload]);
};

export const FAILURE_FRAME = encodeFrame(Buffer.from([AgentMessage.failure]));

/** Reads SSH wire types from a payload; throws RangeError past its end. */
class Reader {
  private readonly buffer: Buffer;
  private offset = 0;
  constructor(buffer: Buffer) {
    this.buffer = buffer;
  }

  uint32(): number {
    if (this.offset + 4 > this.buffer.length) throw new RangeError("uint32 past the end");
    const value = this.buffer.readUInt32BE(this.offset);
    this.offset += 4;
    return value;
  }

  byte(): number {
    if (this.offset + 1 > this.buffer.length) throw new RangeError("byte past the end");
    return this.buffer[this.offset++] ?? 0;
  }

  string(): Buffer {
    const length = this.uint32();
    if (this.offset + length > this.buffer.length) throw new RangeError("string past the end");
    const value = this.buffer.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }
}

const orNull = <A>(read: () => A): A | null => {
  try {
    return read();
  } catch {
    return null;
  }
};

export interface AgentKey {
  readonly blob: Buffer;
  readonly type: string;
  readonly comment: string;
  readonly fingerprint: string;
}

/** As `ssh-keygen -l` prints it. */
export const fingerprint = (blob: Buffer): string =>
  `SHA256:${NodeCrypto.createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;

export const keyType = (blob: Buffer): string =>
  orNull(() => new Reader(blob).string().toString("utf8")) ?? "unknown";

/** The keys in an identities answer; null when the payload is not one. */
export const parseIdentities = (payload: Buffer): ReadonlyArray<AgentKey> | null =>
  orNull(() => {
    const reader = new Reader(payload);
    if (reader.byte() !== AgentMessage.identitiesAnswer) return null;
    const count = reader.uint32();
    const keys: Array<AgentKey> = [];
    for (let index = 0; index < count; index++) {
      const blob = Buffer.from(reader.string());
      const comment = reader.string().toString("utf8");
      keys.push({ blob, type: keyType(blob), comment, fingerprint: fingerprint(blob) });
    }
    return keys;
  });

/** The key a sign request wants a signature from; null when the payload is not one. */
export const signRequestKey = (payload: Buffer): Buffer | null =>
  orNull(() => {
    const reader = new Reader(payload);
    return reader.byte() === AgentMessage.signRequest ? Buffer.from(reader.string()) : null;
  });

export const extensionName = (payload: Buffer): string | null =>
  orNull(() => {
    const reader = new Reader(payload);
    return reader.byte() === AgentMessage.extension ? reader.string().toString("utf8") : null;
  });

/**
 * OpenSSH binds each agent connection to the server it talks to before it asks for a signature:
 * the server's host key, and whether the request came through agent forwarding.
 */
export interface SessionBind {
  readonly hostKey: Buffer;
  readonly forwarding: boolean;
}

export const SESSION_BIND = "session-bind@openssh.com";

export const parseSessionBind = (payload: Buffer): SessionBind | null =>
  orNull(() => {
    const reader = new Reader(payload);
    if (reader.byte() !== AgentMessage.extension) return null;
    if (reader.string().toString("utf8") !== SESSION_BIND) return null;
    const hostKey = Buffer.from(reader.string());
    reader.string(); // session identifier
    reader.string(); // signature over it
    return { hostKey, forwarding: reader.byte() !== 0 };
  });

export const REQUEST_IDENTITIES_FRAME = encodeFrame(Buffer.from([AgentMessage.requestIdentities]));
