function pick(source, keys) {
  return Object.fromEntries(keys.filter(key => source[key] !== undefined).map(key => [key, source[key]]));
}
const person = value => value ? pick(value, ["id", "name"]) : null;

// Select the public DTO explicitly. Keep this independent of internal Run event and tool schemas.
export function publicRoomMessage(message) {
  const result = pick(message, ["id", "roomId", "seq", "rev", "kind", "text", "createdAt", "updatedAt",
    "clientId", "askAi", "skill", "replyTo", "status", "event"]);
  const data = message.data;
  return {
    ...result,
    reasoning: "", reasoningMs: null,
    attachments: message.attachments.map(file => pick(file, ["id", "mediaType", "size", "width", "height", "url"])),
    author: person(message.author), stoppedBy: person(message.stoppedBy),
    error: message.error ? pick(message.error, ["code", "message"]) : null,
    ...(message.purpose && { purpose: message.purpose }),
    ...(message.auto && { auto: pick(message.auto, ["sourceMessages", "previousAdoptedId", "workId", "undone"]) }),
    data: data ? {
      ...pick(data, ["execution", "runStatus", "guardrail", "automatic", "groupAi",
        "name", "aiConcurrency", "role", "sourceMessages", "previousAdoptedId", "title", "summary",
        "taskId", "taskAction", "taskStatus", "linkKind", "versionId", "workVersionId",
        "artifactId", "sourceMessageId"]),
      // Artifact audit links may belong to a private workspace, including historical events.
      ...(!message.event?.startsWith("artifact.") && pick(data, ["runId"])),
      // Diagnostics stay internal. The compatibility metrics DTO already selects timing and count only.
      ...(data.executionMetrics && { executionMetrics: pick(data.executionMetrics,
        ["path", "durationMs", "firstTokenMs", "firstTextMs", "outputTokens"]) }),
      ...(data.quotedVersion && { quotedVersion: pick(data.quotedVersion, ["id", "title"]) }),
      ...(data.user && { user: person(data.user) }),
      ...(data.by && { by: person(data.by) }),
      ...(data.invitedBy && { invitedBy: person(data.invitedBy) }),
      ...(data.proposal && { proposal: pick(data.proposal, ["kind", "text", "baseId", "baseTitle"]) }),
      ...(data.approval && { approval: { by: person(data.approval.by), triggerId: data.approval.triggerId } }),
    } : null,
  };
}
