import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { type App, createApp } from "../src/app.ts";
import type { AuthSettings } from "../src/config.ts";
import { createMemoryLogger, type Logger } from "../src/log.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

export function repoPath(...parts: string[]): string {
  return join(root, ...parts);
}

export async function makeApp(options?: {
  polls?: number[];
  auth?: AuthSettings;
  now?: () => Date;
}): Promise<{
  app: App;
  logger: Logger & {
    entries: { message: string; fields: Record<string, unknown> }[];
  };
  outputDir: string;
  cleanup: () => Promise<void>;
}> {
  const temp = await Deno.makeTempDir({ prefix: "bulk-fhir-" });
  const logger = createMemoryLogger();
  const polls = options?.polls ? [...options.polls] : undefined;
  const app = await createApp({
    criteriaDir: repoPath("data", "match-criteria"),
    memberNdjsonDir: repoPath("data", "member-ndjson"),
    outputDir: join(temp, "output"),
    groupsDir: join(temp, "groups"),
    logger,
    randomPolls: polls ? () => polls.shift() ?? 2 : () => 2,
    now: options?.now ?? (() => new Date("2026-12-03T18:00:00.000Z")),
    auth: options?.auth,
  });
  return {
    app,
    logger,
    outputDir: join(temp, "output"),
    cleanup: () => Deno.remove(temp, { recursive: true }),
  };
}

export function request(path: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/fhir+json");
  }
  if (
    !headers.has("prefer") && init.method && init.method !== "GET" &&
    init.method !== "DELETE"
  ) {
    headers.set("prefer", "respond-async");
  }
  return new Request(`http://localhost${path}`, { ...init, headers });
}

export async function readJson(
  response: Response,
): Promise<Record<string, unknown>> {
  return await response.json();
}

export function ndjson(text: string): Record<string, unknown>[] {
  return text.split("\n").filter((line) => line.trim() !== "").map((line) =>
    JSON.parse(line)
  );
}
