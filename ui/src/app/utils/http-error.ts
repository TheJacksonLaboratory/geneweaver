/**
 * Turning a failed API call into a sentence a user can act on (G3-790).
 *
 * Every page reports failures the same way: this text, shown where the content would have
 * been and, for an action, as a toast (`NotifyService`). A failure is never only a
 * `console.error` and a blank page.
 */

/** The parts of an `HttpErrorResponse` read here. */
export interface HttpFailure {
  status?: number;
  error?: { detail?: unknown } | null;
}

/** The API's own explanation: a FastAPI `detail` string, or its 422 validation messages. */
export function httpErrorDetail(error: HttpFailure | null | undefined): string | undefined {
  const detail = error?.error?.detail;
  if (typeof detail === 'string' && detail.trim()) {
    return detail;
  }
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item: { msg?: unknown }) => (typeof item?.msg === 'string' ? item.msg : undefined))
      .filter((message): message is string => !!message);
    return messages.length ? messages.join('; ') : undefined;
  }
  return undefined;
}

/**
 * Why `action` failed, e.g. `describeHttpError(error, 'load this gene set')`.
 *
 * The API's detail where it gave one, else a sentence for the status.
 */
export function describeHttpError(error: HttpFailure | null | undefined, action: string): string {
  const detail = httpErrorDetail(error);
  const status = error?.status;
  if (status === 0) {
    return `Could not reach GeneWeaver to ${action}. Check your connection and try again.`;
  }
  if (status === 401) {
    return detail ?? `Sign in to ${action}.`;
  }
  if (status === 403) {
    return detail ?? `You do not have access to ${action}.`;
  }
  if (status === 404) {
    return detail ?? `Could not ${action}: it was not found.`;
  }
  if (detail) {
    return detail;
  }
  if (status !== undefined && status >= 500) {
    return `GeneWeaver could not ${action} (HTTP ${status}). Try again in a minute.`;
  }
  return `Could not ${action}${status ? ` (HTTP ${status})` : ''}.`;
}
