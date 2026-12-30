/** The server refused a request: its reason, for people, and its code. */
export class RequestError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** A JSON answer, or a RequestError with its reason (or `fallback`). */
export async function jsonBody(res: Response, fallback: string): Promise<Record<string, unknown>> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) return body;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  throw new RequestError(res.status, text(body.code), text(body.error) || fallback);
}
