/** A service error that carries the HTTP status its route should return. */
export class HttpError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = "HttpError";
  }
}
