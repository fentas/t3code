// Fork: settings that only T3 Pools has. Chat width "Two thirds" sits with the other widths in Appearance.
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { usePrimaryPoolsSnapshot } from "../pools/PoolsChrome";
import { SshAccessDetails } from "../pools/PoolsSsh";
import { Switch } from "../ui/switch";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting, useSettingsSubsection } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function T3PoolsSettingsPanel() {
  const gt = useGT();
  const subsection = useSettingsSubsection();
  const searchableSetting = useSearchableSetting();
  const detailsOpen = useScopedSettings((settings) => settings.backgroundWorkDetailsOpen);
  const updateSettings = useUpdateScopedSettings();
  const snapshot = usePrimaryPoolsSnapshot(usePrimaryEnvironmentId());

  return (
    <SettingsPageContainer>
      <SettingsSection {...subsection("t3-pools-chat")}>
        <SettingsRow
          {...searchableSetting("background-work-details")}
          description={gt`Open the details of running commands and subagents on the line above the composer. Hide still closes them while the work runs.`}
          resetAction={
            detailsOpen !== DEFAULT_UNIFIED_SETTINGS.backgroundWorkDetailsOpen ? (
              <SettingResetButton
                ariaLabel={gt`Reset background work details to default`}
                onClick={() =>
                  updateSettings({
                    backgroundWorkDetailsOpen: DEFAULT_UNIFIED_SETTINGS.backgroundWorkDetailsOpen,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={detailsOpen}
              onCheckedChange={(checked) =>
                updateSettings({ backgroundWorkDetailsOpen: Boolean(checked) })
              }
              aria-label={gt`Open background work details`}
            />
          }
        />
      </SettingsSection>
      <SettingsSection {...subsection("t3-pools-ssh")}>
        <SettingsRow
          {...searchableSetting("ssh-access")}
          description={gt`Agents in T3 Pools and herdr panes reach your ssh-agent through T3 Pools. When one wants a signature from a key, it waits up to 2 minutes for your answer. Your own terminals use the agent directly.`}
        >
          <SshAccessDetails snapshot={snapshot} />
        </SettingsRow>
      </SettingsSection>
    </SettingsPageContainer>
  );
}
