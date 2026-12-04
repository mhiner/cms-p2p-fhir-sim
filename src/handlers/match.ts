// $bulk-member-match kickoff.
// Compares each submitted member with data/match-criteria, buckets them into
// matched / not-matched / consent-constrained Groups, and writes those Groups
// as NDJSON. The POST returns 202; the Group id used for export is in
// X-Matched-Group-Id and in MatchedMembers.ndjson.

import { join } from "node:path";

import { toNdjson, writeNdjson } from "../fhir/files.ts";
import { buildMatchGroups } from "../fhir/groups.ts";
import { classifyMembers, readCriteriaDir } from "../fhir/match.ts";
import { parseMemberBundles } from "../fhir/parameters.ts";
import {
  absoluteUrl,
  empty,
  jobId,
  readJsonBody,
  requestOrigin,
  requireAsync,
} from "../http.ts";
import type { HandlerResult, OutputFile } from "../types.ts";
import type { AppContext } from "./context.ts";

/** POST /fhir/Group/$bulk-member-match. Requires Prefer: respond-async. */
export async function kickoffMatch(
  ctx: AppContext,
  req: Request,
): Promise<HandlerResult> {
  requireAsync(req);
  // One Parameters.MemberBundle per member: Patient, CoverageToMatch, Consent.
  const members = parseMemberBundles(await readJsonBody(req));
  // Local population. Re-read on each call so criteria edits apply without a restart.
  const criteria = await readCriteriaDir(ctx.options.criteriaDir);
  // outcome is matched, not-matched, or consent-constrained. The consent stub always permits.
  const results = classifyMembers(members, criteria);
  // built.matched.id is the fictitious group id the client passes to export.
  const built = buildMatchGroups(results, ctx.now());
  await ctx.groups.save(built.matched);
  if (built.unmatched) await ctx.groups.save(built.unmatched);
  if (built.consentConstrained) await ctx.groups.save(built.consentConstrained);

  const id = jobId();
  // Files land in data/output/{jobId} and are later served from /external-files/{jobId}.
  const dir = join(ctx.options.outputDir, id);
  // Manifest entries. MatchedMembers is always present; the other Groups only when non-empty.
  // Parameters.ndjson is the STU 2.1 envelope around the same Groups.
  const output: OutputFile[] = [];
  output.push(
    await writeResource(
      dir,
      "Group",
      "MatchedMembers.ndjson",
      built.matched.resource,
    ),
  );
  if (built.unmatched) {
    output.push(
      await writeResource(
        dir,
        "Group",
        "NonMatchedMembers.ndjson",
        built.unmatched.resource,
      ),
    );
  }
  if (built.consentConstrained) {
    output.push(
      await writeResource(
        dir,
        "Group",
        "ConsentConstrainedMembers.ndjson",
        built.consentConstrained.resource,
      ),
    );
  }
  output.push(
    await writeResource(
      dir,
      "Parameters",
      "Parameters.ndjson",
      built.parameters,
    ),
  );

  const job = ctx.jobs.create({
    id,
    kind: "bulk-member-match",
    groupId: built.matched.id,
    requestUrl: absoluteUrl(req),
    // Zero in-progress polls: the first status GET returns the manifest.
    pollsRequired: 0,
    pollsCompleted: 0,
    status: "in-progress",
    createdAt: ctx.now().toISOString(),
    output,
    errors: [],
  });

  // Log line of "patientId=outcome" (or the submitted id when nobody matched).
  const summary = results.map((result) => {
    const who = result.patientId ?? submittedLabel(result.submitted.patient) ??
      `member-${result.submitted.index}`;
    return `${who}=${result.outcome}`;
  }).join(",");
  ctx.options.logger.info("bulk-member-match", {
    jobId: job.id,
    matchedGroupId: built.matched.id,
    matched: results.filter((result) => result.outcome === "matched").length,
    notMatched: results.filter((result) =>
      result.outcome === "not-matched"
    ).length,
    consentConstrained:
      results.filter((result) => result.outcome === "consent-constrained")
        .length,
    results: summary,
  });

  const statusPath = `/fhir/Group/$bulk-member-match-status/${job.id}`;
  return {
    response: empty(202, {
      "content-location": `${requestOrigin(req)}${statusPath}`,
      "preference-applied": "respond-async",
      "x-matched-group-id": built.matched.id,
    }),
    log: {
      jobId: job.id,
      matchedGroupId: built.matched.id,
      operation: "$bulk-member-match",
    },
  };
}

/** One FHIR resource as a single-line NDJSON file, with manifest count 1. */
async function writeResource(
  dir: string,
  type: string,
  fileName: string,
  resource: unknown,
): Promise<OutputFile> {
  await writeNdjson(dir, fileName, toNdjson([resource]));
  return { type, fileName, count: 1 };
}

/** Submitted Patient.id, used in the log when the member did not match a local chart. */
function submittedLabel(patient: Record<string, unknown>): string | undefined {
  return typeof patient.id === "string" ? patient.id : undefined;
}
