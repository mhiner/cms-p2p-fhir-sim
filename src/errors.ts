export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = "processing",
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/** OAuth 2.0 token-endpoint error. The body is an OAuth error, not an OperationOutcome. */
export class OAuthError extends Error {
  constructor(
    readonly status: number,
    readonly oauthError: string,
    description?: string,
  ) {
    super(description ?? oauthError);
    this.name = "OAuthError";
  }
}
