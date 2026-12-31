import { createFileRoute } from "@tanstack/react-router";

import { T3PoolsSettingsPanel } from "../components/settings/T3PoolsSettingsPanel";

export const Route = createFileRoute("/_chat/settings/t3-pools")({
  component: T3PoolsSettingsPanel,
});
