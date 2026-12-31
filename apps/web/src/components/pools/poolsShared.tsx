// Fork: agent pools. Pieces the Pools page, the sidebar and the thread header share.
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { poolsPartyName } from "@t3tools/client-runtime/state/pools";
import {
  POOLS_OWNER,
  type PoolAgent,
  type PoolApproval,
  type PoolKnowledgeKind,
  type PoolKnowledgeWrite,
  type PoolMemberRole,
  type PoolsAction,
  type PoolsSnapshot,
  type PoolStatus,
} from "@t3tools/contracts/pools";
import { Link } from "@tanstack/react-router";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { UserRoundIcon } from "lucide-react";
import type { ReactNode } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { cn } from "../../lib/utils";
import { PROJECT_ICON_COLORS, projectIconColorClassName } from "../../projectIconColors";
import {
  useEnvironmentConnectedWithConfig,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { poolsEnvironment } from "../../state/pools";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Label } from "../ui/label";
import { toastManager } from "../ui/toast";

export type PoolsAct = (action: PoolsAction) => Promise<boolean>;

export const APPROVAL_LABELS: Record<PoolApproval, string> = {
  owner: msg("You decide"),
  leads: msg("Leads decide"),
};

export const KNOWLEDGE_WRITE_LABELS: Record<PoolKnowledgeWrite, string> = {
  members: msg("Every member"),
  leads: msg("Leads only"),
  owner: msg("Only you"),
};

export const STATUS_LABELS: Record<PoolStatus, string | Msg> = {
  proposed: msg({ context: "agent pool status" })`Proposed`,
  active: msg({ context: "agent pool status" })`Active`,
  archived: msg({ context: "agent pool status" })`Archived`,
};

export const MEMBER_ROLE_LABELS: Record<PoolMemberRole, string | Msg> = {
  lead: msg({ context: "role of an agent in a pool" })`Lead`,
  member: msg({ context: "role of an agent in a pool" })`Member`,
};

export const KNOWLEDGE_KIND_LABELS: Record<PoolKnowledgeKind, string | Msg> = {
  lesson: msg({ context: "kind of knowledge base entry" })`Lesson`,
  protocol: msg({ context: "kind of knowledge base entry" })`Protocol`,
  runbook: msg({ context: "kind of knowledge base entry" })`Runbook`,
  reference: msg({ context: "kind of knowledge base entry" })`Reference`,
  decision: msg({ context: "kind of knowledge base entry" })`Decision`,
};

/** Stands where an agent name would, for the owner's own requests and decisions. */
const OWNER_NAME = msg({
  context: "the person who owns this machine, listed among agent names",
})`you`;

const OWNER_NAME_START = msg({
  context: "the person who owns this machine, starting a sentence, listed among agent names",
})`You`;

/** Names an agent or the owner; `start` capitalises the owner's word at the start of a sentence. */
export function usePartyName(snapshot: PoolsSnapshot) {
  const m = useMessages();
  return (id: string, start = false): string =>
    id === POOLS_OWNER
      ? m(start ? OWNER_NAME_START : OWNER_NAME)
      : poolsPartyName(snapshot, id, m(OWNER_NAME));
}

export function agentThreadParams(environmentId: EnvironmentId, agent: PoolAgent) {
  return buildThreadRouteParams(scopeThreadRef(environmentId, agent.threadId));
}

export const APPROVALS: ReadonlyArray<PoolApproval> = ["owner", "leads"];
export const KNOWLEDGE_WRITES: ReadonlyArray<PoolKnowledgeWrite> = ["members", "leads", "owner"];

/** The primary environment's live pools, or why there are none to show. */
export function usePoolsLive() {
  const m = useMessages();
  const environmentId = usePrimaryEnvironmentId();
  const connected = useEnvironmentConnectedWithConfig(environmentId);
  const query = useEnvironmentQuery(
    connected && environmentId !== null
      ? poolsEnvironment.live({ environmentId, input: {} })
      : null,
    m,
  );
  return { environmentId, connected, snapshot: query.data, error: query.error };
}

export function usePoolsAct(environmentId: EnvironmentId | null): {
  readonly act: PoolsAct;
  readonly canAct: boolean;
} {
  const gt = useGT();
  const m = useMessages();
  const canAct = useAtomValue(poolsEnvironment.act.permissionAtom(environmentId));
  const run = useAtomCommand(poolsEnvironment.act, {
    label: "pools act",
    reportFailure: false,
  });
  const act: PoolsAct = async (action) => {
    if (environmentId === null) return false;
    const result = await run({ environmentId, input: { action } });
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: result.value.message });
      return true;
    }
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not change the pools`,
        description: atomCommandFailureMessage(result, m),
      });
    }
    return false;
  };
  return { act, canAct };
}

/** Asks the server without changing anything, such as an auto-join preview; no toast. */
export function usePoolsPreview(
  environmentId: EnvironmentId | null,
): (action: PoolsAction) => Promise<string | null> {
  const run = useAtomCommand(poolsEnvironment.act, {
    label: "pools preview",
    reportFailure: false,
  });
  return async (action) => {
    if (environmentId === null) return null;
    const result = await run({ environmentId, input: { action } });
    return result._tag === "Success" ? result.value.message : null;
  };
}

export async function confirmDestructive(message: string): Promise<boolean> {
  return (
    (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message)
  );
}

const AVATAR_COLORS = PROJECT_ICON_COLORS.map((color) => color.value).filter(
  (color) => color !== "gray",
);

function avatarColor(name: string) {
  let hash = 0;
  for (const character of name) hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length] ?? "blue";
}

function initials(name: string): string {
  const parts = name.split(/[-_.\s]+/u).filter((part) => part !== "");
  const letters =
    parts.length > 1 ? `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}` : name.slice(0, 2);
  return letters.toUpperCase();
}

const AVATAR_SIZES = {
  xs: "size-3.5 text-5xs",
  sm: "size-5 text-4xs",
  md: "size-7 text-3xs",
  lg: "size-9 text-xs",
} as const;

/** A round monogram in a colour that stays with the agent's name. */
export function AgentAvatar({
  name,
  size = "md",
  className,
}: {
  readonly name: string;
  readonly size?: keyof typeof AVATAR_SIZES;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full font-mono font-semibold tracking-tight select-none",
        AVATAR_SIZES[size],
        projectIconColorClassName(avatarColor(name)),
        className,
      )}
      style={{ backgroundColor: "color-mix(in srgb, currentColor 16%, transparent)" }}
    >
      {initials(name)}
    </span>
  );
}

export function OwnerAvatar({
  size = "md",
  className,
}: {
  readonly size?: keyof typeof AVATAR_SIZES;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground",
        AVATAR_SIZES[size],
        className,
      )}
    >
      <UserRoundIcon className="size-[60%]" />
    </span>
  );
}

/** Overlapping avatars of a pool's members, the first few only. */
export function AvatarStack({
  names,
  max = 5,
}: {
  readonly names: ReadonlyArray<string>;
  readonly max?: number;
}) {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  return (
    <span className="flex items-center">
      {shown.map((name) => (
        <AgentAvatar
          key={name}
          name={name}
          size="sm"
          className="-ms-1 ring-2 ring-background first:ms-0"
        />
      ))}
      {rest > 0 ? (
        <span className="-ms-1 inline-flex size-5 items-center justify-center rounded-full bg-muted text-3xs font-medium text-muted-foreground ring-2 ring-background">
          +{rest}
        </span>
      ) : null}
    </span>
  );
}

export function PoolStatusDot({ status }: { readonly status: PoolStatus }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-2 shrink-0 rounded-full",
        status === "active"
          ? "bg-success"
          : status === "proposed"
            ? "bg-warning"
            : "bg-muted-foreground/40",
      )}
    />
  );
}

export function AgentThreadLink({
  environmentId,
  agent,
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly agent: PoolAgent;
  readonly className?: string;
}) {
  const gt = useGT();
  const title = agent.threadTitle?.trim() || gt`Open thread`;
  return (
    <Link
      to="/$environmentId/$threadId"
      params={agentThreadParams(environmentId, agent)}
      className={cn(
        "min-w-0 truncate text-muted-foreground underline decoration-muted-foreground/40 underline-offset-2 hover:text-foreground hover:decoration-foreground/60",
        className,
      )}
      dir={textDirection(title)}
    >
      {title}
    </Link>
  );
}

export function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  readonly label: string;
  readonly hint?: ReactNode;
  readonly htmlFor?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
