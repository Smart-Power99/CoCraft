/** Errors the Harness raises for callers to map to their own surface (HTTP status, CLI exit, ...). */
export class HarnessError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
    this.name = new.target.name;
  }
}

export class ConfigError extends HarnessError {
  constructor(message: string, options?: ErrorOptions) {
    super("config_error", message, options);
  }
}

export class UnknownModelError extends HarnessError {
  constructor(key: string) {
    super("unknown_model", `Model "${key}" is not enabled`);
  }
}

export class SessionNotFoundError extends HarnessError {
  constructor(sessionId: string) {
    super("session_not_found", `Session ${sessionId} does not exist`);
  }
}

export class SessionBusyError extends HarnessError {
  constructor(sessionId: string) {
    super("session_busy", `Session ${sessionId} already has a running run`);
  }
}

export class RunNotFoundError extends HarnessError {
  constructor(runId: string) {
    super("run_not_found", `Run ${runId} does not exist`);
  }
}

export class RunNotActiveError extends HarnessError {
  constructor(runId: string) {
    super("run_not_active", `Run ${runId} is not running`);
  }
}

export class InvalidModelOptionsError extends HarnessError {
  constructor(message: string) {
    super("invalid_model_options", message);
  }
}

export class UnknownProviderError extends HarnessError {
  constructor(id: string) {
    super("unknown_provider", `Provider "${id}" is not configured`);
  }
}

export class ProviderError extends HarnessError {
  constructor(message: string) {
    super("provider_error", message);
  }
}

export class RunServiceUnavailableError extends HarnessError {
  constructor(message: string) {
    super("run_service_unavailable", message);
  }
}
