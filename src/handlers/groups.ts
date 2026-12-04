// Group read and search after $bulk-member-match.
// GET /fhir/Group returns a searchset of every Group this process has built
// (matched, not-matched, and consent-constrained). GET /fhir/Group/{id}
// returns the FHIR Group itself. Only the matched Group can be exported.

import { fhirJson, outcome, requestOrigin } from "../http.ts";
import type { HandlerResult } from "../types.ts";
import type { AppContext } from "./context.ts";

/**
 * GET /fhir/Group. Optional identifier is a FHIR token: either the group id
 * or system|id. The value after the last "|" is what we compare.
 */
export function searchGroups(
  ctx: AppContext,
  req: Request,
  url: URL,
): HandlerResult {
  const identifier = url.searchParams.get("identifier");
  // In-memory groups reloaded from data/groups at startup.
  let groups = ctx.groups.list();
  if (identifier) {
    const value = identifier.includes("|")
      ? identifier.slice(identifier.lastIndexOf("|") + 1)
      : identifier;
    groups = groups.filter((group) => group.id === value);
  }
  const origin = requestOrigin(req);
  return {
    response: fhirJson(200, {
      resourceType: "Bundle",
      type: "searchset",
      total: groups.length,
      entry: groups.map((group) => ({
        fullUrl: `${origin}/fhir/Group/${group.id}`,
        resource: group.resource,
      })),
    }),
    log: { matches: groups.length },
  };
}

/** GET /fhir/Group/{id}. Returns the FHIR Group resource, not the on-disk wrapper. */
export function readGroup(ctx: AppContext, id: string): HandlerResult {
  const group = ctx.groups.get(id);
  if (!group) return outcome(404, "not-found", `Group/${id} was not found`);
  return {
    response: fhirJson(200, group.resource),
    log: { groupId: id, category: group.category },
  };
}
