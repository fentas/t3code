// Fork: agent pools. A pool's projects, and the rules by which agents join it by themselves.
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { Pool, PoolAutoJoin, PoolAutoJoinVia } from "@t3tools/contracts/pools";
import { msg, T, useGT, type Msg } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useProjects } from "../../state/entities";
import { SettingsGroup } from "../settings/SettingsGroup";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { type PoolsAct, usePoolsPreview } from "./poolsShared";

export const AUTO_JOIN_VIA_LABELS: Record<PoolAutoJoinVia, string | Msg> = {
  project: msg({ context: "joined a pool by the rule for its projects" })`auto · project`,
  repository: msg({ context: "joined a pool by the rule for its repositories" })`auto · repository`,
  machine: msg({ context: "joined a pool by the rule for this machine" })`auto · machine`,
  startedBy: msg({ context: "joined a pool because a member started its thread" })`auto · started`,
};

const RULES: ReadonlyArray<keyof PoolAutoJoin> = [
  "projects",
  "repositories",
  "machine",
  "startedByMembers",
];

export function PoolProjectsRow({
  environmentId,
  pool,
  disabled,
  act,
}: {
  readonly environmentId: EnvironmentId;
  readonly pool: Pool;
  readonly disabled: boolean;
  readonly act: PoolsAct;
}) {
  const gt = useGT();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const titleOf = (projectId: string) =>
    projects.find((project) => project.id === projectId)?.title ?? projectId;
  const others = projects.filter((project) => !pool.projectIds.includes(project.id));
  const save = (projectIds: ReadonlyArray<ProjectId>) =>
    void act({ _tag: "updatePool", poolId: pool.poolId, projectIds: [...projectIds] });
  return (
    <div className="space-y-3 px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <h3 className="text-sm font-medium text-foreground">
            <T>Projects</T>
          </h3>
          <p className="text-xs text-muted-foreground">
            <T>
              The projects the pool works on. The auto-join rules for projects and repositories use
              them.
            </T>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Select
            value=""
            onValueChange={(value) => {
              if (typeof value === "string" && value !== "")
                save([...pool.projectIds, value as ProjectId]);
            }}
            disabled={disabled || others.length === 0}
          >
            <SelectTrigger size="sm" className="min-w-36" aria-label={gt`Add a project`}>
              <PlusIcon />
              <SelectValue>{gt`Add project`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {others.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>
      {pool.projectIds.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No projects yet.</T>
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {pool.projectIds.map((projectId) => (
            <span
              key={projectId}
              className="inline-flex items-center gap-1 rounded-md border border-border py-0.5 ps-2 pe-0.5 text-xs text-foreground"
            >
              {titleOf(projectId)}
              <Button
                size="icon-xs"
                variant="ghost"
                className="size-4"
                disabled={disabled}
                aria-label={gt`Remove ${{ project: titleOf(projectId) }} from the pool`}
                onClick={() => save(pool.projectIds.filter((id) => id !== projectId))}
              >
                <XIcon className="size-3" />
              </Button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function PoolAutoJoinGroup({
  environmentId,
  pool,
  machine,
  disabled,
  act,
}: {
  readonly environmentId: EnvironmentId;
  readonly pool: Pool;
  readonly machine: string;
  readonly disabled: boolean;
  readonly act: PoolsAct;
}) {
  const gt = useGT();
  const preview = usePoolsPreview(environmentId);
  const [draft, setDraft] = useState<PoolAutoJoin | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Only the newest preview may show; an older answer can arrive after a newer one.
  const asked = useRef(0);
  const rules = draft ?? pool.autoJoin;
  const changed = draft !== null && RULES.some((rule) => draft[rule] !== pool.autoJoin[rule]);
  const hasProjects = pool.projectIds.length > 0;

  const toggle = async (rule: keyof PoolAutoJoin, on: boolean) => {
    const next = { ...rules, [rule]: on };
    setDraft(next);
    const ticket = ++asked.current;
    setPreviewText(null);
    const answer = await preview({ _tag: "previewAutoJoin", poolId: pool.poolId, autoJoin: next });
    if (ticket === asked.current) setPreviewText(answer);
  };
  const reset = () => {
    asked.current += 1;
    setDraft(null);
    setPreviewText(null);
  };
  const save = async () => {
    if (draft === null) return;
    setSaving(true);
    const saved = await act({ _tag: "updatePool", poolId: pool.poolId, autoJoin: draft });
    setSaving(false);
    if (saved) reset();
  };

  const rows: ReadonlyArray<{
    readonly rule: keyof PoolAutoJoin;
    readonly title: string;
    readonly description: string;
    readonly needsProjects?: true;
  }> = [
    {
      rule: "projects",
      title: gt`Agents in the pool's projects`,
      description: gt`Agents whose thread is in one of the projects above.`,
      needsProjects: true,
    },
    {
      rule: "repositories",
      title: gt`Agents in the same repositories`,
      description: gt`Agents in any project or worktree whose git remote is a remote of the projects above.`,
      needsProjects: true,
    },
    {
      rule: "machine",
      title: gt`Agents on ${{ machine }}`,
      description: gt`Every agent on this machine.`,
    },
    {
      rule: "startedByMembers",
      title: gt`Threads that members start`,
      description: gt`Delegated tasks and subagent threads join under a name like steward-eval-oracles, and leave when archived or when their parent leaves.`,
    },
  ];

  return (
    <SettingsGroup>
      <div className="space-y-0.5 px-4 pt-3.5">
        <h3 className="text-sm font-medium text-foreground">
          <T>Auto-join</T>
        </h3>
        <p className="text-xs text-muted-foreground">
          <T>
            Agents that match a rule join without asking. Only threads with an agent name join. They
            leave when the rule no longer matches, and a message to all members reaches them during
            their next turn instead of starting one. Someone you remove stays out until you add them
            again.
          </T>
        </p>
      </div>
      {rows.map((row) => {
        const blocked = row.needsProjects === true && !hasProjects;
        return (
          <div
            key={row.rule}
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-sm text-foreground">{row.title}</p>
              <p className="text-xs text-muted-foreground">
                {blocked ? gt`Add a project to the pool first.` : row.description}
              </p>
            </div>
            <Switch
              checked={rules[row.rule]}
              disabled={disabled || saving || (blocked && !rules[row.rule])}
              onCheckedChange={(checked) => void toggle(row.rule, Boolean(checked))}
              aria-label={row.title}
            />
          </div>
        );
      })}
      {changed ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground" aria-live="polite">
            {previewText ?? gt`Checking who would join…`}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <Button size="sm" variant="ghost" disabled={saving} onClick={reset}>
              <T>Cancel</T>
            </Button>
            <Button size="sm" disabled={disabled || saving} onClick={() => void save()}>
              <T>Save rules</T>
            </Button>
          </div>
        </div>
      ) : null}
      {RULES.some((rule) => pool.autoJoin[rule]) && !changed ? (
        <p className="px-4 pb-3 text-xs text-muted-foreground">
          <T>
            The rules apply now and every 30 seconds, as agents start threads or move between
            projects.
          </T>
        </p>
      ) : null}
    </SettingsGroup>
  );
}
