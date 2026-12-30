// Fork: agent pools. The threads pools point at, and how T3 Pools posts its notices into them.
import { CommandId, MessageId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

/**
 * How a notice reaches a thread. `queue`: after the turn that runs now. `steer`: into the running
 * turn, or as a new turn when none runs. `auto`: a new turn, or queued behind a running one.
 */
export type PoolNoticeMode = "queue" | "steer" | "auto";

/** The threads pools point at: their titles, and a way to post the pool's notices into them. */
export class PoolThreads extends Context.Service<
  PoolThreads,
  {
    readonly describe: (
      threadId: ThreadId,
    ) => Effect.Effect<{ readonly title: string; readonly projectId: ProjectId } | null>;
    /** Posts a T3 Pools notice in the thread (queued by default). It reads as from T3 Code, never from the user. */
    readonly notify: (
      threadId: ThreadId,
      text: string,
      mode?: PoolNoticeMode,
    ) => Effect.Effect<void>;
  }
>()("t3/pools/PoolThreads") {}

/** Production thread access: titles from the shell, notices as T3 Code system messages. */
export const layer = Layer.effect(
  PoolThreads,
  Effect.gen(function* () {
    const management = yield* ThreadManagement.ThreadManagementService;
    const random = yield* SecureRandom.SecureRandom;
    return PoolThreads.of({
      describe: Effect.fn("PoolThreads.describe")((threadId: ThreadId) =>
        management.getThreadShell(threadId).pipe(
          Effect.map((shell) =>
            shell === null || shell.archivedAt !== null
              ? null
              : { title: shell.title, projectId: shell.projectId },
          ),
          Effect.orElseSucceed(() => null),
        ),
      ),
      notify: Effect.fn("PoolThreads.notify")(
        function* (threadId: ThreadId, text: string, mode: PoolNoticeMode = "queue") {
          const shell = yield* management.getThreadShell(threadId);
          if (shell === null || shell.archivedAt !== null) return;
          const id = yield* random.uuidV4();
          yield* management.sendToThread({
            projectId: shell.projectId,
            commandId: CommandId.make(`pools:${id}`),
            threadId,
            messageId: MessageId.make(`pools:${id}`),
            text,
            attachments: [],
            mode,
            createdBy: "system",
            creationSource: "server",
          });
        },
        (effect, threadId) =>
          effect.pipe(
            Effect.catch((error) =>
              Effect.logWarning("pool notice was not delivered", {
                threadId,
                message: error.message,
              }),
            ),
          ),
      ),
    });
  }),
);
