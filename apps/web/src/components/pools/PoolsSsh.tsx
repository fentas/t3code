// Fork: agent pools. The SSH gate in the app: key requests that wait for the owner, a key badge on
// threads that may use a key, the sidebar indicator and the SSH access section in Settings.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { poolsSshGrantsForThread } from "@t3tools/client-runtime/state/pools";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  PoolsSnapshot,
  PoolsSsh,
  PoolsSshDuration,
  PoolsSshGrant,
  PoolsSshRequest,
} from "@t3tools/contracts/pools";
import { Link, useLocation } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { KeyRoundIcon } from "lucide-react";
import { createPortal } from "react-dom";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useNowSecond } from "../../hooks/useNowSecond";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { usePrimaryPoolsSnapshot } from "./PoolsChrome";
import { type PoolsAct, usePoolsAct } from "./poolsShared";

const clockTime = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** "3 h 12 min", "45 min" or "until revoked". */
function useTimeLeft() {
  const gt = useGT();
  return (expiresAt: string | null, now: number) => {
    if (expiresAt === null) return gt`until revoked`;
    // `now` is the start of the minute, so rounding down shows a fresh 4-hour grant as "4 h".
    const minutes = Math.max(1, Math.floor((Date.parse(expiresAt) - now) / 60_000));
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return gt`${{ minutes }} min`;
    return rest === 0 ? gt`${{ hours }} h` : gt`${{ hours }} h ${{ rest }} min`;
  };
}

/** The grant that lasts longest; it decides what a badge shows. */
const longest = (grants: ReadonlyArray<PoolsSshGrant>) =>
  grants.reduce<PoolsSshGrant | undefined>(
    (best, grant) =>
      best === undefined ||
      grant.expiresAt === null ||
      (best.expiresAt !== null && grant.expiresAt > best.expiresAt)
        ? grant
        : best,
    undefined,
  );

function SshRequestCard({
  environmentId,
  request,
  act,
  canAct,
  floating,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly request: PoolsSshRequest;
  readonly act: PoolsAct;
  readonly canAct: boolean;
  readonly floating: boolean;
}) {
  const gt = useGT();
  const now = useNowSecond();
  const secondsLeft = Math.max(0, Math.ceil((Date.parse(request.deadline) - now) / 1000));
  const answer = (allow: boolean, duration?: PoolsSshDuration) =>
    void act({
      _tag: "answerSshRequest",
      requestId: request.requestId,
      allow,
      ...(duration === undefined ? {} : { duration }),
    });
  return (
    <section
      aria-label={gt`SSH key request from ${{ caller: request.label }}`}
      className={cn(
        "rounded-xl border border-warning/40 bg-popover p-3 text-sm text-popover-foreground",
        floating && "pointer-events-auto w-[23rem] max-w-[calc(100vw-2rem)] shadow-lg",
      )}
    >
      <div className="flex items-start gap-2.5">
        <KeyRoundIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium">
            <T>
              <Var>{request.label}</Var> wants to use your SSH key <Var>{request.keyComment}</Var>
            </T>
          </p>
          <p className="text-xs text-muted-foreground">
            {request.host === null ? (
              <T>The server it connects to is not in known_hosts.</T>
            ) : (
              <T>
                To connect to <Var>{request.host}</Var>.
              </T>
            )}{" "}
            {request.forwarded ? (
              <T>It comes through agent forwarding on another machine.</T>
            ) : null}{" "}
            <T>
              It waits <Var>{secondsLeft}</Var> s more.
            </T>
          </p>
          {request.threadId === null || environmentId === null ? null : (
            <p className="text-xs">
              <Link
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams(scopeThreadRef(environmentId, request.threadId))}
                className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                <T>Open the thread</T>
              </Link>
            </p>
          )}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-1.5">
        <Button
          size="compact"
          variant="ghost-muted"
          disabled={!canAct}
          onClick={() => answer(false)}
        >
          <T>Deny</T>
        </Button>
        <Button
          size="compact"
          variant="outline"
          disabled={!canAct}
          onClick={() => answer(true, "once")}
        >
          <T>Once</T>
        </Button>
        <Button
          size="compact"
          variant="outline"
          disabled={!canAct}
          onClick={() => answer(true, "4h")}
        >
          <T>4 hours</T>
        </Button>
        <Button size="compact" disabled={!canAct} onClick={() => answer(true, "untilRevoked")}>
          <T>Until revoked</T>
        </Button>
      </div>
    </section>
  );
}

/**
 * Key requests float above everything, dialogs and the settings page included, until the owner
 * answers or they time out. Settings → T3 Pools shows them in place instead.
 */
export function SshRequestPrompts() {
  const environmentId = usePrimaryEnvironmentId();
  const snapshot = usePrimaryPoolsSnapshot(environmentId);
  const { act, canAct } = usePoolsAct(environmentId);
  const pathname = useLocation({ select: (location) => location.pathname });
  const requests = snapshot?.ssh.requests ?? [];
  if (requests.length === 0 || pathname === "/settings/t3-pools") return null;
  return createPortal(
    <div className="pointer-events-none fixed right-4 bottom-4 z-[70] flex flex-col items-end gap-2">
      {requests.map((request) => (
        <SshRequestCard
          key={request.requestId}
          environmentId={environmentId}
          request={request}
          act={act}
          canAct={canAct}
          floating
        />
      ))}
    </div>,
    document.body,
  );
}

/** A key badge in the thread header while the thread may use a key, or asks to. */
export function ThreadSshBadge({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const timeLeft = useTimeLeft();
  const nowMinute = useNowMinute();
  const primary = usePrimaryEnvironmentId();
  const snapshot = usePrimaryPoolsSnapshot(primary === environmentId ? primary : null);
  if (snapshot === null || snapshot.ssh.status !== "on") return null;
  const grants = poolsSshGrantsForThread(snapshot, threadId);
  const asking = snapshot.ssh.requests.some((request) => request.threadId === threadId);
  const grant = longest(grants);
  if (grant === undefined && !asking) return null;
  const now = Date.parse(`${nowMinute}:00.000Z`);
  const keys = grants.map((entry) => entry.keyComment).join(", ");
  return (
    <SharedTooltipTrigger
      render={
        <Badge
          variant={asking ? "warning" : "outline"}
          size="sm"
          render={<Link to="/settings/t3-pools" aria-label={gt`SSH access of this thread`} />}
        />
      }
      label={
        asking ? (
          <T>This thread waits for your answer to use an SSH key.</T>
        ) : grant?.expiresAt === null ? (
          <T>
            This thread may use <Var>{keys}</Var> until you revoke it.
          </T>
        ) : (
          <T>
            This thread may use <Var>{keys}</Var> until{" "}
            <Var>{clockTime(grant?.expiresAt ?? "")}</Var>.
          </T>
        )
      }
    >
      <KeyRoundIcon />
      {asking ? gt`SSH · asking` : gt`SSH · ${{ left: timeLeft(grant?.expiresAt ?? null, now) }}`}
    </SharedTooltipTrigger>
  );
}

/** What the sidebar shows: nothing while no one has or asks for access. */
export function useSshSidebarState(): { readonly grants: number; readonly requests: number } {
  const snapshot = usePrimaryPoolsSnapshot(usePrimaryEnvironmentId());
  if (snapshot === null || snapshot.ssh.status !== "on") return { grants: 0, requests: 0 };
  return { grants: snapshot.ssh.grants.length, requests: snapshot.ssh.requests.length };
}

export function SshSidebarIcon({ asking }: { readonly asking: boolean }) {
  return (
    <>
      <KeyRoundIcon className={asking ? "text-warning" : undefined} />
      {asking ? (
        <span
          aria-hidden
          className="absolute right-1 top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
        />
      ) : null}
    </>
  );
}

function GateStatus({ ssh }: { readonly ssh: PoolsSsh }) {
  if (ssh.status === "elsewhere") return <T>Another T3 Pools on this machine runs the gate.</T>;
  if (ssh.status === "off") {
    return (
      <T>
        The gate is off: <Var>{ssh.reason ?? "unknown reason"}</Var>
      </T>
    );
  }
  if (!ssh.agentReachable) {
    return (
      <T>
        The gate is on, but your ssh-agent does not answer at <Var>{ssh.upstream}</Var>.
      </T>
    );
  }
  if (ssh.keys.length === 0) {
    return <T>The gate is on. No key is unlocked: run ssh-add in a terminal.</T>;
  }
  return (
    <T>
      The gate is on. Unlocked:{" "}
      <Var>{ssh.keys.map((key) => key.comment || key.type).join(", ")}</Var>.
    </T>
  );
}

function GrantRow({
  grant,
  act,
  canAct,
  now,
}: {
  readonly grant: PoolsSshGrant;
  readonly act: PoolsAct;
  readonly canAct: boolean;
  readonly now: number;
}) {
  const gt = useGT();
  const timeLeft = useTimeLeft();
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <KeyRoundIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">
          <T>
            <Var>{grant.label}</Var> may use <Var>{grant.keyComment}</Var>
          </T>
        </p>
        <p className="text-xs text-muted-foreground">
          {grant.expiresAt === null ? (
            <T>Until you revoke it.</T>
          ) : (
            <T>
              <Var>{timeLeft(grant.expiresAt, now)}</Var> left, until{" "}
              <Var>{clockTime(grant.expiresAt)}</Var>.
            </T>
          )}{" "}
          {grant.lastUsedAt === null ? null : (
            <T>
              Last used at <Var>{clockTime(grant.lastUsedAt)}</Var>.
            </T>
          )}
        </p>
      </div>
      <Button
        size="compact"
        variant="outline"
        disabled={!canAct}
        aria-label={gt`Revoke ${{ caller: grant.label }}'s use of ${{ key: grant.keyComment }}`}
        onClick={() =>
          void act({
            _tag: "revokeSshGrant",
            subject: grant.subject,
            fingerprint: grant.fingerprint,
          })
        }
      >
        <T>Revoke</T>
      </Button>
    </li>
  );
}

/** The gate's state, waiting requests and every grant, for Settings → T3 Pools. */
export function SshAccessDetails({ snapshot }: { readonly snapshot: PoolsSnapshot | null }) {
  const environmentId = usePrimaryEnvironmentId();
  const { act, canAct } = usePoolsAct(environmentId);
  const nowMinute = useNowMinute();
  if (snapshot === null) return <T>Connecting to T3 Pools…</T>;
  const { ssh } = snapshot;
  const now = Date.parse(`${nowMinute}:00.000Z`);
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        <GateStatus ssh={ssh} />
      </p>
      {ssh.requests.map((request) => (
        <SshRequestCard
          key={request.requestId}
          environmentId={environmentId}
          request={request}
          act={act}
          canAct={canAct}
          floating={false}
        />
      ))}
      {ssh.grants.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No agent may use a key now. Agents ask when they need one.</T>
        </p>
      ) : (
        <ul className="divide-y divide-border/60">
          {ssh.grants.map((grant) => (
            <GrantRow
              key={`${grant.subject}\n${grant.fingerprint}`}
              grant={grant}
              act={act}
              canAct={canAct}
              now={now}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
