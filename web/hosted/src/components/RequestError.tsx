export function RequestError({ message, onRetry, retryLabel = "重试" }: {
  message: string; onRetry: () => void; retryLabel?: string;
}) {
  return <div className="request-error" role="alert">
    <p>{message}</p>
    <button type="button" className="btn btn--secondary btn--compact" onClick={onRetry}>{retryLabel}</button>
  </div>;
}
