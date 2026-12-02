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
