import { HttpError } from "../errors.ts";
import { isRecord } from "../http.ts";
import type { ExportRequest, SubmittedMember } from "../types.ts";

const RESOURCE_TYPE = /^[A-Z][A-Za-z0-9]+$/;
const PAYER_EXPORT = "hl7.fhir.us.davinci-pdex#payertopayer";

export function parseMemberBundles(body: unknown): SubmittedMember[] {
  if (
    !isRecord(body) || body.resourceType !== "Parameters" ||
    !Array.isArray(body.parameter)
  ) {
    throw new HttpError(
      400,
      "Body must be a Parameters resource with MemberBundle parameters",
      "invalid",
    );
  }
  const bundles = body.parameter.filter((entry) =>
    isRecord(entry) && entry.name === "MemberBundle"
  );
  if (bundles.length === 0) {
    throw new HttpError(
      400,
      "At least one MemberBundle parameter is required",
      "invalid",
    );
  }
  return bundles.map((bundle, index) => {
    const parts = Array.isArray(bundle.part)
      ? bundle.part.filter(isRecord)
      : [];
    const patient = partResource(parts, "MemberPatient");
    const coverage = partResource(parts, "CoverageToMatch");
    const consent = partResource(parts, "Consent");
    if (!patient) {
      throw new HttpError(
        400,
        `MemberBundle[${index}] is missing MemberPatient`,
        "invalid",
      );
    }
    if (!coverage) {
      throw new HttpError(
        400,
        `MemberBundle[${index}] is missing CoverageToMatch`,
        "invalid",
      );
    }
    if (!consent) {
      throw new HttpError(
        400,
        `MemberBundle[${index}] is missing Consent`,
        "invalid",
      );
    }
    return {
      index,
      patient,
      coverageToMatch: coverage,
      coverageToLink: partResource(parts, "CoverageToLink"),
      consent,
    };
  });
}

export function parseExportRequest(
  url: URL,
  body: unknown | undefined,
  kind: "export" | "davinci-data-export",
): ExportRequest {
  const request: ExportRequest = {
    types: splitTypes(url.searchParams.getAll("_type").join(",")),
    since: url.searchParams.get("_since") ?? undefined,
    until: url.searchParams.get("_until") ?? undefined,
    patients: patientParams(url.searchParams.getAll("patient")),
    typeFilter: url.searchParams.get("_typeFilter") ?? undefined,
  };
  if (body !== undefined) {
    if (
      !isRecord(body) || body.resourceType !== "Parameters" ||
      !Array.isArray(body.parameter)
    ) {
      throw new HttpError(
        400,
        "Export body must be a Parameters resource",
        "invalid",
      );
    }
    const types: string[] = [];
    const patients: string[] = [];
    let sawType = false;
    let sawPatient = false;
    for (const parameter of body.parameter) {
      if (!isRecord(parameter) || typeof parameter.name !== "string") continue;
      const name = parameter.name;
      if (name === "_type") {
        sawType = true;
        types.push(...(splitTypes(stringValue(parameter)) ?? []));
      } else if (name === "_since") {
        request.since = stringValue(parameter);
      } else if (name === "_until") {
        request.until = stringValue(parameter);
      } else if (name === "_typeFilter") {
        request.typeFilter = stringValue(parameter);
      } else if (name === "exportType") {
        request.exportType = stringValue(parameter);
      } else if (name === "patient") {
        sawPatient = true;
        const reference = patientReference(parameter);
        if (reference) patients.push(reference);
      }
    }
    if (sawType) request.types = types.length ? types : null;
    if (sawPatient) request.patients = patients;
  }

  if (request.types?.some((type) => !RESOURCE_TYPE.test(type))) {
    throw new HttpError(
      400,
      "_type must be a comma-separated list of FHIR resource names",
      "invalid",
    );
  }
  request.since = checkInstant(request.since, "_since");
  request.until = checkInstant(request.until, "_until");
  if (
    request.since && request.until &&
    Date.parse(request.since) >= Date.parse(request.until)
  ) {
    throw new HttpError(400, "_since must be earlier than _until", "invalid");
  }
  if (
    kind === "davinci-data-export" && request.exportType &&
    request.exportType !== PAYER_EXPORT
  ) {
    throw new HttpError(
      400,
      `exportType must be ${PAYER_EXPORT} when supplied`,
      "invalid",
    );
  }
  return request;
}

export const PAYER_TO_PAYER_EXPORT = PAYER_EXPORT;

function partResource(
  parts: Record<string, unknown>[],
  name: string,
): Record<string, unknown> | undefined {
  const part = parts.find((entry) => entry.name === name);
  if (!part || !isRecord(part.resource)) return undefined;
  return part.resource;
}

function splitTypes(value: string | null | undefined): string[] | null {
  if (!value) return null;
  const types = value.split(",").map((part) => part.trim()).filter(Boolean);
  return types.length ? types : null;
}

function patientParams(values: string[]): string[] | null {
  const ids = values.map(patientIdFromReference).filter((id): id is string =>
    Boolean(id)
  );
  return ids.length ? ids : null;
}

function patientReference(
  parameter: Record<string, unknown>,
): string | undefined {
  if (isRecord(parameter.valueReference)) {
    const reference = parameter.valueReference.reference;
    if (typeof reference === "string") return patientIdFromReference(reference);
  }
  const direct = stringValue(parameter);
  return direct ? patientIdFromReference(direct) : undefined;
}

export function patientIdFromReference(reference: string): string | undefined {
  const trimmed = reference.trim();
  const prefixed = trimmed.match(/^Patient\/([A-Za-z0-9._-]+)$/);
  if (prefixed) return prefixed[1];
  if (/^[A-Za-z0-9._-]+$/.test(trimmed)) return trimmed;
  return undefined;
}

function stringValue(parameter: Record<string, unknown>): string | undefined {
  for (
    const key of [
      "valueCanonical",
      "valueUri",
      "valueUrl",
      "valueInstant",
      "valueDateTime",
      "valueString",
      "valueCode",
    ]
  ) {
    const value = parameter[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}

function checkInstant(
  value: string | undefined,
  name: string,
): string | undefined {
  if (!value) return undefined;
  if (Number.isNaN(Date.parse(value))) {
    throw new HttpError(400, `${name} is not a valid instant`, "invalid");
  }
  return value;
}
