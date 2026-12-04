// Bulk export for a matched Group.
// $export (GET, query parameters) and $davinci-data-export (POST, Parameters
// body) share this file. Kickoff returns 202. pollsRequired status calls then
// return 202, and the following call returns the NDJSON manifest. The files
// are the matched patients' per-type NDJSON concatenated into data/output/{jobId}.

import { join } from "node:path";

import { HttpError } from "../errors.ts";
import { concatenatePatients, toNdjson, writeNdjson } from "../fhir/files.ts";
import { parseExportRequest } from "../fhir/parameters.ts";
import {
  absoluteUrl,
  completionManifest,
  empty,
  inProgress,
  jobId,
  outcome,
  randomPollCount,
  readJsonBody,
  requestOrigin,
  requireAsync,
} from "../http.ts";
import type { HandlerResult, Job } from "../types.ts";
import { type AppContext, authSettings } from "./context.ts";

/**
 * Start $export or $davinci-data-export for a matched Group.
 * kind selects the status URL ($export-status vs $davinci-data-export-status).
 * The NDJSON is not built until the completing poll.
 */
export async function kickoffExport(
  ctx: AppContext,
  req: Request,
  url: URL,
  groupId: string,
  kind: "export" | "davinci-data-export",
): Promise<HandlerResult> {
  requireAsync(req);
  const format = url.searchParams.get("_outputFormat");
  if (
    format && format !== "application/fhir+ndjson" &&
    format !== "application/ndjson"
  ) {
    throw new HttpError(
      406,
      `Unsupported _outputFormat ${format}`,
      "not-supported",
    );
  }
  // _type, _since, _until, patient, and exportType. Applied later in buildExport.
  // _typeFilter is accepted and logged, then ignored.
  const exportRequest = parseExportRequest(url, await readJsonBody(req), kind);
  const group = ctx.groups.get(groupId);
  if (!group) {
    throw new HttpError(404, `Group/${groupId} was not found`, "not-found");
  }
  if (group.category !== "matched") {
    throw new HttpError(
      400,
      `Group/${groupId} is ${group.category}. Export the matched-members group`,
      "invalid",
    );
  }
  if (exportRequest.typeFilter) {
    ctx.options.logger.info("type-filter-ignored", {
      groupId,
      typeFilter: exportRequest.typeFilter,
    });
  }
  // How many status polls return 202 before the next one returns the file list.
  // Default is a random integer from 2 through 20. Tests inject randomPolls.
  const pollsRequired = ctx.options.randomPolls?.() ?? randomPollCount();
  if (!Number.isInteger(pollsRequired) || pollsRequired < 1) {
    throw new Error("randomPolls() must return a positive integer");
  }
  const id = jobId();
  // Operation name used both in logs and in the Content-Location path.
  const operation = kind === "export" ? "$export" : "$davinci-data-export";
  const job = ctx.jobs.create({
    id,
    kind,
    groupId,
    requestUrl: absoluteUrl(req),
    pollsRequired,
    pollsCompleted: 0,
    status: "in-progress",
    createdAt: ctx.now().toISOString(),
    exportRequest,
  });
  ctx.options.logger.info("export-accepted", {
    jobId: job.id,
    groupId,
    operation,
    pollsRequired,
    types: exportRequest.types?.join(",") ?? "*",
    patients: exportRequest.patients?.join(",") ?? "*",
  });
  const statusPath = `/fhir/Group/${groupId}/${operation}-status/${job.id}`;
  return {
    response: empty(202, {
      "content-location": `${requestOrigin(req)}${statusPath}`,
      "preference-applied": "respond-async",
    }),
    log: { jobId: job.id, groupId, operation, pollsRequired },
  };
}

/**
 * Status poll for export and for $bulk-member-match.
 * groupId, when present, must match the job so a status URL cannot be reused
 * against a different Group. Repeat polls after completion return the same manifest.
 */
export async function pollJob(
  ctx: AppContext,
  req: Request,
  id: string,
  groupId?: string,
): Promise<HandlerResult> {
  const job = ctx.jobs.get(id);
  if (!job || (groupId && job.groupId !== groupId)) {
    return outcome(404, "not-found", `Unknown job ${id}`);
  }
  if (job.status === "cancelled") {
    return outcome(404, "not-found", `Job ${id} was cancelled`, { jobId: id });
  }
  if (job.status === "error") {
    return outcome(500, "exception", job.errorMessage ?? "Job failed", {
      jobId: id,
    });
  }
  if (job.status === "complete") {
    return completionManifest(
      job,
      requestOrigin(req),
      authSettings(ctx.options).enabled,
    );
  }

  job.pollsCompleted += 1;
  // pollsRequired is the number of in-progress polls. The next poll returns the manifest.
  if (job.pollsCompleted <= job.pollsRequired) return inProgress(job);

  // One build shared by concurrent polls that cross the threshold together.
  if (!job.build) job.build = finishJob(ctx, job);
  try {
    await job.build;
  } catch (error) {
    job.status = "error";
    job.errorMessage = error instanceof Error ? error.message : "Job failed";
    ctx.options.logger.error("job-failed", {
      jobId: job.id,
      error: job.errorMessage,
    });
    return outcome(500, "exception", job.errorMessage, { jobId: job.id });
  }
  return completionManifest(
    job,
    requestOrigin(req),
    authSettings(ctx.options).enabled,
  );
}

/**
 * DELETE on a status URL. Marks the job cancelled and removes its output
 * directory. Later polls and file downloads are 404.
 */
export async function cancelJob(
  ctx: AppContext,
  id: string,
  groupId?: string,
): Promise<HandlerResult> {
  const job = ctx.jobs.get(id);
  if (
    !job || (groupId && job.groupId !== groupId) || job.status === "cancelled"
  ) {
    return outcome(404, "not-found", `Unknown job ${id}`);
  }
  job.status = "cancelled";
  await Deno.remove(join(ctx.options.outputDir, job.id), { recursive: true })
    .catch((error) => {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    });
  return {
    response: empty(202),
    log: { jobId: id, groupId: job.groupId, phase: "cancelled" },
  };
}

/**
 * Mark the job complete. Match jobs already wrote their NDJSON at kickoff.
 * Export jobs concatenate member files here. expiresAt is 24 hours out.
 */
async function finishJob(ctx: AppContext, job: Job): Promise<void> {
  if (job.kind !== "bulk-member-match") await buildExport(ctx, job);
  const now = ctx.now();
  job.completedAt = now.toISOString();
  // HTTP-date advertised on the completed manifest via the Expires header.
  job.expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toUTCString();
  job.status = "complete";
}

/**
 * Concatenate data/member-ndjson/{patientId}/{Type}.ndjson for the Group's
 * patients into one file per resource type. Unknown patient references and
 * patients with no NDJSON directory become an OperationOutcome error file
 * instead of failing the export.
 */
async function buildExport(ctx: AppContext, job: Job): Promise<void> {
  const group = ctx.groups.get(job.groupId ?? "");
  if (!group) throw new Error(`Group ${job.groupId} is no longer available`);
  const filters = job.exportRequest;
  // Defaults to every member of the matched Group. A patient parameter narrows this.
  let patientIds = group.patientIds;
  // Requested patients who are not on the Group. Reported, not exported.
  const invalid: string[] = [];
  if (filters?.patients) {
    patientIds = [];
    for (const patientId of filters.patients) {
      if (group.patientIds.includes(patientId)) patientIds.push(patientId);
      else invalid.push(patientId);
    }
  }
  // Retrieval directory for this job. URLs point at /external-files/{jobId}/ instead.
  const dir = join(ctx.options.outputDir, job.id);
  const built = await concatenatePatients({
    memberNdjsonDir: ctx.options.memberNdjsonDir,
    outputDir: dir,
    patientIds,
    types: filters?.types ?? null,
    since: filters?.since,
    until: filters?.until,
  });
  const issues = [
    ...invalid.map((patientId) =>
      `Patient/${patientId} is not a member of Group/${group.id}`
    ),
    ...built.missingPatientIds.map((patientId) =>
      `No NDJSON directory for Patient/${patientId}`
    ),
  ];
  const errors = [];
  if (issues.length > 0) {
    const resources = issues.map((diagnostics) => ({
      resourceType: "OperationOutcome",
      issue: [{ severity: "error", code: "not-found", diagnostics }],
    }));
    await writeNdjson(dir, "OperationOutcome.ndjson", toNdjson(resources));
    errors.push({
      type: "OperationOutcome",
      fileName: "OperationOutcome.ndjson",
      count: resources.length,
    });
  }
  job.output = built.files;
  job.errors = errors;
  ctx.options.logger.info("export-files", {
    jobId: job.id,
    groupId: group.id,
    patients: patientIds.join(","),
    files: built.files.map((file) => `${file.fileName}:${file.count}`).join(
      ",",
    ),
  });
}
