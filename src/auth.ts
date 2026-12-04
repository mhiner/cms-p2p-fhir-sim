import { randomBytes, timingSafeEqual } from "node:crypto";

import type { AuthSettings } from "./config.ts";
import { OAuthError } from "./errors.ts";

interface IssuedToken {
  expiresAt: number;
}

export class TokenStore {
  private tokens = new Map<string, IssuedToken>();

  issue(now: Date, ttlSeconds: number): {
    access_token: string;
    token_type: "Bearer";
    expires_in: number;
  } {
    const accessToken = randomBytes(32).toString("hex");
    this.tokens.set(accessToken, {
      expiresAt: now.getTime() + ttlSeconds * 1000,
    });
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ttlSeconds,
    };
  }

  valid(accessToken: string, now: Date): boolean {
    const issued = this.tokens.get(accessToken);
    if (!issued) return false;
    if (issued.expiresAt <= now.getTime()) {
      this.tokens.delete(accessToken);
      return false;
    }
    return true;
  }
}

export interface TokenRequest {
  grantType?: string;
  clientId?: string;
  clientSecret?: string;
}

export async function parseTokenRequest(req: Request): Promise<TokenRequest> {
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    throw new OAuthError(
      400,
      "invalid_request",
      "Token requests use application/x-www-form-urlencoded",
    );
  }
  const basic = basicCredentials(req.headers.get("authorization"));
  const text = await req.text();
  const params = new URLSearchParams(text);
  const grantType = params.get("grant_type") ?? undefined;
  const bodyId = params.get("client_id") ?? undefined;
  const bodySecret = params.get("client_secret") ?? undefined;
  if (basic && bodyId !== undefined && bodyId !== basic.clientId) {
    throw new OAuthError(
      400,
      "invalid_request",
      "client_id does not match the Authorization header",
    );
  }
  if (basic && bodySecret !== undefined && bodySecret !== basic.clientSecret) {
    throw new OAuthError(
      400,
      "invalid_request",
      "client_secret does not match the Authorization header",
    );
  }
  return {
    grantType,
    clientId: basic?.clientId ?? bodyId,
    clientSecret: basic?.clientSecret ?? bodySecret,
  };
}

export function authenticateClient(
  request: TokenRequest,
  settings: AuthSettings,
  now: Date,
  tokens: TokenStore,
) {
  if (!request.grantType) {
    throw new OAuthError(400, "invalid_request", "grant_type is required");
  }
  if (request.grantType !== "client_credentials") {
    throw new OAuthError(
      400,
      "unsupported_grant_type",
      "Only grant_type=client_credentials is supported",
    );
  }
  const clientId = request.clientId ?? "";
  const clientSecret = request.clientSecret ?? "";
  const idMatches = safeEqual(clientId, settings.clientId);
  const secretMatches = safeEqual(clientSecret, settings.clientSecret);
  if (!idMatches || !secretMatches) {
    throw new OAuthError(401, "invalid_client", "Unknown client or secret");
  }
  return tokens.issue(now, settings.tokenTtlSeconds);
}

function basicCredentials(
  header: string | null,
): { clientId: string; clientSecret: string } | undefined {
  if (!header) return undefined;
  const match = header.match(/^Basic\s+(\S+)$/i);
  if (!match) return undefined;
  let decoded: string;
  try {
    decoded = atob(match[1]);
  } catch {
    throw new OAuthError(
      401,
      "invalid_client",
      "Authorization Basic value is not base64",
    );
  }
  const split = decoded.indexOf(":");
  if (split < 0) {
    throw new OAuthError(
      401,
      "invalid_client",
      "Authorization Basic value must be client_id:client_secret",
    );
  }
  return {
    clientId: decodeComponent(decoded.slice(0, split)),
    clientSecret: decodeComponent(decoded.slice(split + 1)),
  };
}

function decodeComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function safeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}
