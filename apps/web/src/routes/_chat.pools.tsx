// Fork: agent pools.
import { createFileRoute } from "@tanstack/react-router";

import { PoolsPage, poolsSearchFromUrl } from "../components/pools/PoolsPage";

export const Route = createFileRoute("/_chat/pools")({
  validateSearch: poolsSearchFromUrl,
  component: PoolsPage,
});
