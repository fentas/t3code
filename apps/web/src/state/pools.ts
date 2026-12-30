// Fork: agent pools.
import { createPoolsEnvironmentAtoms } from "@t3tools/client-runtime/state/pools";

import { connectionAtomRuntime } from "../connection/runtime";

export const poolsEnvironment = createPoolsEnvironmentAtoms(connectionAtomRuntime);
