// Simulated external NDJSON host.
// Manifest URLs use /external-files/{jobId}/{file}.ndjson on this same server
// so a client follows an absolute URL that is not under /fhir. Only files
// recorded on the job are served, and a cancelled job no longer serves them.

import { join } from "node:path";

import { outcome } from "../http.ts";
import type { HandlerResult } from "../types.ts";
import type { AppContext } from "./context.ts";

/** Resource-type or match-result file names. Rejects path separators. */
const FILE_NAME = /^[A-Za-z][A-Za-z0-9_-]*\.ndjson$/;

/**
 * GET /external-files/{jobId}/{fileName}.
 * id is the job id. fileName must be one of that job's output or error files.
 */
export async function readExternalFile(
  ctx: AppContext,
  id: string,
  fileName: string,
): Promise<HandlerResult> {
  if (!FILE_NAME.test(fileName)) {
    return outcome(404, "not-found", "Unknown file");
  }
  const job = ctx.jobs.get(id);
  // output is the exported NDJSON; errors is OperationOutcome.ndjson when present.
  const known = [...(job?.output ?? []), ...(job?.errors ?? [])];
  const file = job && job.status !== "cancelled"
    ? known.find((entry) => entry.fileName === fileName)
    : undefined;
  if (!job || !file) {
    return outcome(404, "not-found", `Unknown file ${fileName}`, {
      jobId: id,
      file: fileName,
    });
  }
  const bytes = await Deno.readFile(join(ctx.options.outputDir, id, fileName));
  return {
    response: new Response(bytes, {
      status: 200,
      headers: {
        "content-type": "application/fhir+ndjson",
        "cache-control": "no-store",
      },
    }),
    log: { jobId: id, file: fileName, bytes: bytes.byteLength },
  };
}
