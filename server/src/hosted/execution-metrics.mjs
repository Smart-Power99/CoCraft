// Local message metadata only. Never accept prompts, deltas, tool arguments or provider errors.
export function executionMetrics(path, now = () => performance.now()) {
  const started = now();
  let firstTokenMs, firstTextMs;
  const usages = [];
  const elapsed = () => Math.max(0, Math.round(now() - started));
  return {
    token() { firstTokenMs ??= elapsed(); },
    text() { firstTokenMs ??= elapsed(); firstTextMs ??= elapsed(); },
    usage(value) { usages.push(value ?? {}); },
    finish(completed) {
      const result = { path, durationMs: elapsed() };
      if (firstTokenMs !== undefined) result.firstTokenMs = firstTokenMs;
      if (firstTextMs !== undefined) result.firstTextMs = firstTextMs;
      // Missing usage on any SDK step leaves the aggregate unknown, including cancellation.
      if (completed && usages.length && usages.every(value => Number.isSafeInteger(value.outputTokens) && value.outputTokens >= 0)) {
        const outputTokens = usages.reduce((sum, value) => sum + value.outputTokens, 0);
        if (Number.isSafeInteger(outputTokens)) result.outputTokens = outputTokens;
      }
      return result;
    },
  };
}
