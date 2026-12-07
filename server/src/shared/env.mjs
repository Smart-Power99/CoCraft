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

// The Hosted flag has never selected a Local execution path.
export function assertLegacyExecution(env = process.env) {
  if (harnessEnabled(env)) throw new Error("HARNESS_ENABLED=1 尚不可用；Local 请保留 0，使用 COCRAFT_HARNESS_LOCAL_CHAT 切换聊天链路");
}

export function localChatHarnessEnabled(env) {
  const value = env.COCRAFT_HARNESS_LOCAL_CHAT ?? "0";
  if (value === "0" || value === "1") return value === "1";
  throw new Error("COCRAFT_HARNESS_LOCAL_CHAT 只接受 0 或 1");
}
