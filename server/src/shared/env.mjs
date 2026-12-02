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

export function assertLegacyExecution(env = process.env) {
  const enabled = env.HARNESS_ENABLED ?? "0";
  if (enabled === "0") return;
  if (enabled === "1") throw new Error("HARNESS_ENABLED=1 尚不可用；当前版本请设为 0 使用原执行链路");
  throw new Error("HARNESS_ENABLED 只接受 0 或 1");
}
