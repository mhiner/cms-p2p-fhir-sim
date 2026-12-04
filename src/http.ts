import { HttpError, OAuthError } from "./errors.ts";
import type { HandlerResult, Job, OutputFile } from "./types.ts";

const FHIR_JSON = "application/fhir+json";

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

export function fhirJson(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return json(status, body, { "content-type": FHIR_JSON, ...headers });
}

export function empty(
  status: number,
  headers: Record<string, string> = {},
): Response {
  return new Response(null, { status, headers });
}

export function outcome(
  status: number,
  code: string,
  diagnostics: string,
  log?: HandlerResult["log"],
  headers: Record<string, string> = {},
): HandlerResult {
  return {
    response: fhirJson(status, {
      resourceType: "OperationOutcome",
      issue: [{ severity: "error", code, diagnostics }],
    }, headers),
    log,
  };
}

export function fromError(error: unknown): HandlerResult {
  if (error instanceof OAuthError) {
    const headers: Record<string, string> = {
      "cache-control": "no-store",
      "pragma": "no-cache",
    };
    if (error.status === 401) {
      headers["www-authenticate"] = 'Bearer realm="fhir"';
    }
    return {
      response: json(error.status, {
        error: error.oauthError,
        error_description: error.message,
      }, headers),
    };
  }
  if (error instanceof HttpError) {
    return outcome(
      error.status,
      error.code,
      error.message,
      undefined,
      error.status === 401 ? { "www-authenticate": 'Bearer realm="fhir"' } : {},
    );
  }
  const message = error instanceof Error ? error.message : "Internal error";
  return outcome(500, "exception", message);
}

export function requestOrigin(req: Request): string {
  const url = new URL(req.url);
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]
    ?.trim();
  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]
    ?.trim();
  const proto = forwardedProto || url.protocol.replace(/:$/, "");
  const host = forwardedHost || req.headers.get("host") || url.host;
  return `${proto}://${host}`;
}

export function absoluteUrl(req: Request): string {
  const url = new URL(req.url);
  return `${requestOrigin(req)}${url.pathname}${url.search}`;
}

export function requireAsync(req: Request): void {
  const prefer = req.headers.get("prefer") ?? "";
  const accepted = prefer
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .some((part) =>
      part === "respond-async" || part.startsWith("respond-async;")
    );
  if (!accepted) {
    throw new HttpError(
      400,
      "Header Prefer: respond-async is required for this operation",
      "invalid",
    );
  }
}

export function jobId(): string {
  return `job-${crypto.randomUUID()}`;
}

export function fictitiousGroupId(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

/**
 * How many status polls return 202 before the next poll returns the file list.
 * Inclusive range: 2 through 20.
 */
export function randomPollCount(): number {
  return 2 + Math.floor(Math.random() * 19);
}

export function progressText(job: Job): string {
  return `processing poll ${job.pollsCompleted} of ${job.pollsRequired}`;
}

export function inProgress(job: Job): HandlerResult {
  return {
    response: empty(202, {
      "retry-after": "1",
      "x-progress": progressText(job),
      "preference-applied": "respond-async",
    }),
    log: {
      jobId: job.id,
      groupId: job.groupId,
      pollsCompleted: job.pollsCompleted,
      pollsRequired: job.pollsRequired,
      phase: "in-progress",
    },
  };
}

export function completionManifest(
  job: Job,
  origin: string,
  requiresAccessToken = false,
): HandlerResult {
  const fileUrl = (file: OutputFile) => ({
    type: file.type,
    url: `${origin}/external-files/${job.id}/${file.fileName}`,
    count: file.count,
  });
  const output = (job.output ?? []).map(fileUrl);
  const body: Record<string, unknown> = {
    transactionTime: job.completedAt,
    request: job.requestUrl,
    requiresAccessToken,
    output,
    error: (job.errors ?? []).map(fileUrl),
  };
  if (output.length === 0) {
    body.message = "No resources matched the export criteria";
  }
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "expires": job.expiresAt ?? "",
  };
  if (job.kind === "bulk-member-match" && job.groupId) {
    headers["x-matched-group-id"] = job.groupId;
  }
  return {
    response: json(200, body, headers),
    log: {
      jobId: job.id,
      groupId: job.groupId,
      pollsCompleted: job.pollsCompleted,
      pollsRequired: job.pollsRequired,
      phase: "complete",
      files: output.length,
    },
  };
}

export async function readJsonBody(req: Request): Promise<unknown | undefined> {
  const text = await req.text();
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "Request body is not valid JSON", "invalid");
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
