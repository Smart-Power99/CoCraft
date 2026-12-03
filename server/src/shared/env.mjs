// Existing deployments can upgrade before renaming their environment variables.
export function coCraftEnv(env = process.env) {
  const result = { ...env };
  const previousPrefix = "WE_FAMILY_";
  for (const name of Object.keys(env)) {
    if (!name.startsWith(previousPrefix)) continue;
    const current = "COCRAFT_" + name.slice(previousPrefix.length);
    if (!Object.hasOwn(result, current)) result[current] = env[name];
  }
  return result;
}

export function harnessEnabled(env = process.env) {
  const enabled = env.HARNESS_ENABLED ?? "0";
  if (enabled === "0") return false;
  if (enabled === "1") return true;
  throw new Error("HARNESS_ENABLED 只接受 0 或 1");
}

// Local has not migrated; its existing guard remains explicit.
export function assertLegacyExecution(env = process.env) {
  if (harnessEnabled(env)) throw new Error("HARNESS_ENABLED=1 尚不可用；Local 当前请设为 0 使用原执行链路");
}
