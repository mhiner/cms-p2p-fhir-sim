import { cancelJob, kickoffExport, pollJob } from "./handlers/export.ts";
import { readExternalFile } from "./handlers/files.ts";
import { readGroup, searchGroups } from "./handlers/groups.ts";
import { health, help, issueToken, metadata } from "./handlers/info.ts";
import { kickoffMatch } from "./handlers/match.ts";
import type { AppContext } from "./handlers/context.ts";
import type { HandlerResult } from "./types.ts";

export interface Route {
  method: string;
  pattern: RegExp;
  handler: (
    req: Request,
    url: URL,
    match: RegExpMatchArray,
  ) => Promise<HandlerResult> | HandlerResult;
}

export function buildRoutes(ctx: AppContext): Route[] {
  return [
    { method: "GET", pattern: /^\/health$/, handler: () => health() },
    { method: "GET", pattern: /^\/$/, handler: () => help(ctx) },
    {
      method: "POST",
      pattern: /^\/oauth\/token$/,
      handler: (req) => issueToken(ctx, req),
    },
    {
      method: "GET",
      pattern: /^\/fhir\/metadata$/,
      handler: (req) => metadata(ctx, req),
    },
    {
      method: "POST",
      pattern: /^\/fhir\/Group\/\$bulk-member-match$/,
      handler: (req) => kickoffMatch(ctx, req),
    },
    {
      method: "GET",
      pattern: /^\/fhir\/Group\/\$bulk-member-match-status\/([A-Za-z0-9-]+)$/,
      handler: (req, _url, match) => pollJob(ctx, req, match[1]),
    },
    {
      method: "DELETE",
      pattern: /^\/fhir\/Group\/\$bulk-member-match-status\/([A-Za-z0-9-]+)$/,
      handler: (_req, _url, match) => cancelJob(ctx, match[1]),
    },
    {
      method: "GET",
      pattern: /^\/fhir\/Group$/,
      handler: (req, url) => searchGroups(ctx, req, url),
    },
    {
      method: "GET",
      pattern: /^\/fhir\/Group\/([A-Za-z0-9]+)\/\$export$/,
      handler: (req, url, match) =>
        kickoffExport(ctx, req, url, match[1], "export"),
    },
    {
      method: "POST",
      pattern: /^\/fhir\/Group\/([A-Za-z0-9]+)\/\$export$/,
      handler: (req, url, match) =>
        kickoffExport(ctx, req, url, match[1], "export"),
    },
    {
      method: "GET",
      pattern:
        /^\/fhir\/Group\/([A-Za-z0-9]+)\/\$export-status\/([A-Za-z0-9-]+)$/,
      handler: (req, _url, match) => pollJob(ctx, req, match[2], match[1]),
    },
    {
      method: "DELETE",
      pattern:
        /^\/fhir\/Group\/([A-Za-z0-9]+)\/\$export-status\/([A-Za-z0-9-]+)$/,
      handler: (_req, _url, match) => cancelJob(ctx, match[2], match[1]),
    },
    {
      method: "POST",
      pattern: /^\/fhir\/Group\/([A-Za-z0-9]+)\/\$davinci-data-export$/,
      handler: (req, url, match) =>
        kickoffExport(ctx, req, url, match[1], "davinci-data-export"),
    },
    {
      method: "GET",
      pattern: /^\/fhir\/Group\/([A-Za-z0-9]+)\/\$davinci-data-export$/,
      handler: (req, url, match) =>
        kickoffExport(ctx, req, url, match[1], "davinci-data-export"),
    },
    {
      method: "GET",
      pattern:
        /^\/fhir\/Group\/([A-Za-z0-9]+)\/\$davinci-data-export-status\/([A-Za-z0-9-]+)$/,
      handler: (req, _url, match) => pollJob(ctx, req, match[2], match[1]),
    },
    {
      method: "DELETE",
      pattern:
        /^\/fhir\/Group\/([A-Za-z0-9]+)\/\$davinci-data-export-status\/([A-Za-z0-9-]+)$/,
      handler: (_req, _url, match) => cancelJob(ctx, match[2], match[1]),
    },
    {
      method: "GET",
      pattern: /^\/fhir\/Group\/([A-Za-z0-9]+)$/,
      handler: (_req, _url, match) => readGroup(ctx, match[1]),
    },
    {
      method: "GET",
      pattern:
        /^\/external-files\/([A-Za-z0-9-]+)\/([A-Za-z][A-Za-z0-9_-]*\.ndjson)$/,
      handler: (_req, _url, match) => readExternalFile(ctx, match[1], match[2]),
    },
  ];
}
