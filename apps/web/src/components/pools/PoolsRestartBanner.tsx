// Fork: agent pools. A restart onto a newer installed build: when it happens, who goes on by
// themselves after it, and the owner's choices (restart now, postpone, skip this build).
import { poolsAgentForThread } from "@t3tools/client-runtime/state/pools";
import type { PoolsRestart, PoolsSnapshot } from "@t3tools/contracts/pools";
import { part, plural, T, useGT, Var } from "gt-react";
import { LoaderCircleIcon, RefreshCwIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { Button } from "../ui/button";
import type { PoolsAct } from "./poolsShared";

const shortBuild = (build: string) => build.slice(0, 7);
const clockTime = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function continuingNames(snapshot: PoolsSnapshot, restart: PoolsRestart): string {
  return restart.continuing
    .map(
      (entry) =>
        poolsAgentForThread(snapshot, entry.threadId)?.name ?? entry.title ?? entry.threadId,
    )
    .join(", ");
}

export function PoolsRestartBanner({
  snapshot,
  canAct,
  act,
}: {
  readonly snapshot: PoolsSnapshot;
  readonly canAct: boolean;
  readonly act: PoolsAct;
}) {
  const gt = useGT();
  const restart = snapshot.restart;
  if (restart === null) return null;

  if (restart.status === "skipped") {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border/60 bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
        <RefreshCwIcon className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">
          <T>
            Build <Var>{shortBuild(restart.build)}</Var> is installed. T3 Pools stays on{" "}
            <Var>{shortBuild(restart.fromBuild)}</Var> until you restart it.
          </T>
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={!canAct}
          onClick={() => void act({ _tag: "restartNow" })}
        >
          <T>Restart now</T>
        </Button>
      </div>
    );
  }

  const restarting = restart.status === "restarting";
  const count = restart.continuing.length;
  return (
    <section
      aria-label={gt`T3 Pools restart`}
      className={cn(
        "flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm",
        "border-primary/30 bg-primary/8 text-foreground",
      )}
    >
      {restarting ? (
        <LoaderCircleIcon className="size-4 shrink-0 animate-spin text-primary" aria-hidden />
      ) : (
        <RefreshCwIcon className="size-4 shrink-0 text-primary" aria-hidden />
      )}
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium">
          {restarting ? (
            <T>
              T3 Pools is restarting on build <Var>{shortBuild(restart.build)}</Var>.
            </T>
          ) : (
            <T>
              T3 Pools restarts on build <Var>{shortBuild(restart.build)}</Var> at{" "}
              <Var>{clockTime(restart.deadline)}</Var> at the latest (
              <ScheduledRelativeLabel value={restart.deadline} />
              ).
            </T>
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          {restarting ? (
            <T>The window closes and opens again by itself.</T>
          ) : (
            <T>
              Sooner when no agent has worked for 3 minutes. Live agent sessions were told; they end
              with the restart, and their threads stay.
            </T>
          )}{" "}
          {count === 0
            ? gt`No agent asked to go on by itself afterwards.`
            : gt`${plural(
                { count },
                {
                  one: part`${{ count }} goes on by itself afterwards: ${{ names: continuingNames(snapshot, restart) }}.`,
                  other: part`${{ count }} go on by themselves afterwards: ${{ names: continuingNames(snapshot, restart) }}.`,
                },
              )}`}
        </p>
      </div>
      {restarting ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={!canAct}
            onClick={() => void act({ _tag: "skipRestart" })}
          >
            <T>Skip this build</T>
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!canAct}
            onClick={() => void act({ _tag: "postponeRestart" })}
          >
            <T>Postpone 1 hour</T>
          </Button>
          <Button size="sm" disabled={!canAct} onClick={() => void act({ _tag: "restartNow" })}>
            <RefreshCwIcon />
            <T>Restart now</T>
          </Button>
        </div>
      )}
    </section>
  );
}
