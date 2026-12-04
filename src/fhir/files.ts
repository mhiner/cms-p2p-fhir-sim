import { join } from "node:path";

import type { OutputFile } from "../types.ts";

const RESOURCE_FILE = /^[A-Z][A-Za-z0-9]+$/;

export interface BuildResult {
  files: OutputFile[];
  missingPatientIds: string[];
}

export function toNdjson(resources: unknown[]): string {
  if (resources.length === 0) return "";
  return resources.map((resource) => JSON.stringify(resource)).join("\n") +
    "\n";
}

export async function writeNdjson(
  dir: string,
  fileName: string,
  contents: string,
): Promise<void> {
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(join(dir, fileName), contents);
}

/**
 * Concatenate per-patient NDJSON files of the same resource type into one
 * file per type under outputDir.
 */
export async function concatenatePatients(options: {
  memberNdjsonDir: string;
  outputDir: string;
  patientIds: string[];
  types: string[] | null;
  since?: string;
  until?: string;
}): Promise<BuildResult> {
  const missingPatientIds: string[] = [];
  const available = new Map<string, string[]>();
  for (const patientId of options.patientIds) {
    const types = await resourceTypes(options.memberNdjsonDir, patientId);
    if (types === undefined) {
      missingPatientIds.push(patientId);
      continue;
    }
    available.set(patientId, types);
  }

  const wanted = options.types ??
    [...new Set([...available.values()].flat())].sort((a, b) =>
      a.localeCompare(b)
    );

  const files: OutputFile[] = [];
  for (const type of wanted) {
    if (!RESOURCE_FILE.test(type)) continue;
    const lines: string[] = [];
    for (const patientId of options.patientIds) {
      const types = available.get(patientId);
      if (!types?.includes(type)) continue;
      const text = await Deno.readTextFile(
        join(options.memberNdjsonDir, patientId, `${type}.ndjson`),
      );
      for (const line of text.split("\n")) {
        if (line.trim() === "") continue;
        if (lineIncluded(line, options.since, options.until)) lines.push(line);
      }
    }
    if (lines.length === 0) continue;
    const fileName = `${type}.ndjson`;
    await writeNdjson(options.outputDir, fileName, lines.join("\n") + "\n");
    files.push({ type, fileName, count: lines.length });
  }
  return { files, missingPatientIds };
}

async function resourceTypes(
  memberNdjsonDir: string,
  patientId: string,
): Promise<string[] | undefined> {
  const dir = join(memberNdjsonDir, patientId);
  try {
    const types: string[] = [];
    for await (const entry of Deno.readDir(dir)) {
      if (!entry.isFile || !entry.name.endsWith(".ndjson")) continue;
      const type = entry.name.slice(0, -".ndjson".length);
      if (RESOURCE_FILE.test(type)) types.push(type);
    }
    types.sort((a, b) => a.localeCompare(b));
    return types;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return undefined;
    throw error;
  }
}

function lineIncluded(line: string, since?: string, until?: string): boolean {
  if (!since && !until) return true;
  try {
    const resource = JSON.parse(line) as { meta?: { lastUpdated?: unknown } };
    const updated = resource.meta?.lastUpdated;
    if (typeof updated !== "string") return true;
    const timestamp = Date.parse(updated);
    if (Number.isNaN(timestamp)) return true;
    if (since && timestamp <= Date.parse(since)) return false;
    if (until && timestamp >= Date.parse(until)) return false;
    return true;
  } catch {
    return true;
  }
}
