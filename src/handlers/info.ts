// Discovery and authentication endpoints that are not bulk operations.
// /health and / are process checks. /fhir/metadata is the CapabilityStatement.
// /oauth/token mints a bearer token when AUTH_ENABLED=true and answers 404
// when auth is off. These paths stay open when the bearer check is on.

import { authenticateClient, parseTokenRequest } from "../auth.ts";
import { OAuthError } from "../errors.ts";
import { fhirJson, json, requestOrigin } from "../http.ts";
import type { HandlerResult } from "../types.ts";
import { type AppContext, authSettings } from "./context.ts";

/** GET /health. Unauthenticated liveness check. */
export function health(): HandlerResult {
  return { response: json(200, { status: "ok" }) };
}

/** GET /. Plain-text route list. Mentions the token endpoint only when auth is on. */
export function help(ctx: AppContext): HandlerResult {
  const text = [
    "Payer-to-payer bulk FHIR test harness",
    "",
    "POST /fhir/Group/$bulk-member-match",
    "GET  /fhir/Group/$bulk-member-match-status/{jobId}",
    "GET  /fhir/Group/{id}",
    "GET  /fhir/Group/{id}/$export",
    "POST /fhir/Group/{id}/$davinci-data-export",
    "GET  /fhir/metadata",
    "GET  /external-files/{jobId}/{file}.ndjson",
    ...(authSettings(ctx.options).enabled
      ? [
        "POST /oauth/token",
        "Authorization: Bearer is required for /fhir and /external-files",
      ]
      : []),
    "",
  ].join("\n");
  return {
    response: new Response(text, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    }),
  };
}

/**
 * GET /fhir/metadata. Advertises Group read/search and the three bulk operations.
 * When auth is enabled, rest.security points clients at /oauth/token.
 */
export function metadata(ctx: AppContext, req: Request): HandlerResult {
  // Absolute base used in operation definitions, honoring X-Forwarded-Host/Proto.
  const origin = requestOrigin(req);
  const auth = authSettings(ctx.options);
  return {
    response: fhirJson(200, {
      resourceType: "CapabilityStatement",
      status: "active",
      date: ctx.now().toISOString().slice(0, 10),
      kind: "instance",
      software: { name: "ncdhhs-bulk-fhir-test-harness" },
      fhirVersion: "4.0.1",
      format: ["json", "application/fhir+ndjson"],
      rest: [
        {
          mode: "server",
          ...(auth.enabled
            ? {
              security: {
                service: [{
                  coding: [{
                    system:
                      "http://terminology.hl7.org/CodeSystem/restful-security-service",
                    code: "OAuth",
                  }],
                }],
                description:
                  `OAuth 2.0 client credentials at ${origin}/oauth/token`,
              },
            }
            : {}),
          resource: [
            {
              type: "Group",
              interaction: [{ code: "read" }, { code: "search-type" }],
              operation: [
                {
                  name: "bulk-member-match",
                  definition: `${origin}/fhir/Group/$bulk-member-match`,
                },
                {
                  name: "export",
                  definition: `${origin}/fhir/Group/{id}/$export`,
                },
                {
                  name: "davinci-data-export",
                  definition: `${origin}/fhir/Group/{id}/$davinci-data-export`,
                },
              ],
            },
          ],
        },
      ],
    }),
  };
}

/**
 * POST /oauth/token. Client-credentials grant only.
 * The client id and secret are the static pair from the environment.
 * The access token is new on every successful call and expires after tokenTtlSeconds.
 */
export async function issueToken(
  ctx: AppContext,
  req: Request,
): Promise<HandlerResult> {
  const auth = authSettings(ctx.options);
  if (!auth.enabled) {
    throw new OAuthError(
      404,
      "access_denied",
      "OAuth is disabled. Start the server with AUTH_ENABLED=true",
    );
  }
  // Form body and/or HTTP Basic. The secret is not logged.
  const credentials = await parseTokenRequest(req);
  // token.access_token is the bearer value FHIR and file calls must send.
  const token = authenticateClient(credentials, auth, ctx.now(), ctx.tokens);
  return {
    response: json(200, token, {
      "cache-control": "no-store",
      "pragma": "no-cache",
    }),
    log: { clientId: auth.clientId, expiresIn: token.expires_in },
  };
}
