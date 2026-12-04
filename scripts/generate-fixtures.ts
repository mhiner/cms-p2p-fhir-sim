import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const criteriaDir = join(root, "data", "match-criteria");
const memberDir = join(root, "data", "member-ndjson");

interface Person {
  patientId: string;
  family: string;
  given: string[];
  gender: "female" | "male";
  birthDate: string;
  memberId: string;
  lastUpdated: string;
  consentConstraint?: boolean;
  condition: string;
  observation: {
    id: string;
    code: string;
    display: string;
    value: number;
    unit: string;
    lastUpdated?: string;
  }[];
  extraDocument?: boolean;
  extraEob?: boolean;
}

const people: Person[] = [
  {
    patientId: "1001",
    family: "Person",
    given: ["Patricia", "Ann"],
    gender: "female",
    birthDate: "1974-12-25",
    memberId: "55678",
    lastUpdated: "2024-06-15T12:00:00.000Z",
    condition: "Essential hypertension",
    extraDocument: true,
    extraEob: true,
    observation: [
      {
        id: "obs-1001-old",
        code: "8480-6",
        display: "Systolic blood pressure",
        value: 128,
        unit: "mmHg",
        lastUpdated: "2020-05-01T00:00:00.000Z",
      },
      {
        id: "obs-1001-new",
        code: "8480-6",
        display: "Systolic blood pressure",
        value: 122,
        unit: "mmHg",
      },
    ],
  },
  {
    patientId: "2002",
    family: "Smith",
    given: ["William", "John"],
    gender: "male",
    birthDate: "1958-12-25",
    memberId: "45567",
    lastUpdated: "2024-08-01T09:30:00.000Z",
    condition: "Type 2 diabetes mellitus",
    observation: [
      {
        id: "obs-2002",
        code: "4548-4",
        display: "Hemoglobin A1c",
        value: 7.1,
        unit: "%",
      },
    ],
  },
  {
    patientId: "3003",
    family: "Garcia",
    given: ["Maria", "Elena"],
    gender: "female",
    birthDate: "1990-06-14",
    memberId: "88321",
    lastUpdated: "2025-02-01T15:00:00.000Z",
    condition: "Asthma",
    observation: [
      {
        id: "obs-3003",
        code: "20150-9",
        display: "FEV1",
        value: 2.4,
        unit: "L",
      },
    ],
  },
  {
    patientId: "4004",
    family: "Lee",
    given: ["James", "Robert"],
    gender: "male",
    birthDate: "1965-11-02",
    memberId: "22019",
    lastUpdated: "2022-03-01T00:00:00.000Z",
    consentConstraint: true,
    condition: "Low back pain",
    observation: [
      {
        id: "obs-4004",
        code: "72514-3",
        display: "Pain severity",
        value: 4,
        unit: "{score}",
      },
    ],
  },
];

await Deno.mkdir(criteriaDir, { recursive: true });
for (const person of people) {
  const criteria = {
    patientId: person.patientId,
    family: person.family,
    given: person.given,
    birthDate: person.birthDate,
    gender: person.gender,
    identifiers: [
      {
        system: "http://example.org/old-payer/identifiers/member",
        value: person.memberId,
      },
    ],
    subscriberIds: [person.memberId],
    ...(person.consentConstraint ? { consentConstraint: true } : {}),
  };
  await Deno.writeTextFile(
    join(criteriaDir, `${person.patientId}.json`),
    JSON.stringify(criteria, null, 2) + "\n",
  );

  const dir = join(memberDir, person.patientId);
  await Deno.mkdir(dir, { recursive: true });
  const files: Record<string, unknown[]> = {
    Patient: [patientResource(person)],
    Coverage: [coverageResource(person)],
    Condition: [conditionResource(person)],
    Encounter: [encounterResource(person)],
    Observation: person.observation.map((obs) =>
      observationResource(person, obs)
    ),
    ExplanationOfBenefit: [eobResource(person, `${person.patientId}-1`)],
  };
  if (person.extraEob) {
    files.ExplanationOfBenefit.push(
      eobResource(person, `${person.patientId}-2`),
    );
  }
  if (person.extraDocument) {
    files.DocumentReference = [documentResource(person)];
  }
  for (const [type, resources] of Object.entries(files)) {
    const body = resources.map((resource) =>
      JSON.stringify(resource)
    ).join("\n") + "\n";
    await Deno.writeTextFile(join(dir, `${type}.ndjson`), body);
  }
}

function meta(person: Person, lastUpdated = person.lastUpdated) {
  return { lastUpdated };
}

function patientResource(person: Person) {
  return {
    resourceType: "Patient",
    id: person.patientId,
    meta: meta(person),
    identifier: [
      {
        type: {
          coding: [{
            system: "http://terminology.hl7.org/CodeSystem/v2-0203",
            code: "MB",
          }],
        },
        system: "http://example.org/old-payer/identifiers/member",
        value: person.memberId,
      },
    ],
    name: [{ use: "official", family: person.family, given: person.given }],
    gender: person.gender,
    birthDate: person.birthDate,
  };
}

function coverageResource(person: Person) {
  return {
    resourceType: "Coverage",
    id: `cov-${person.patientId}`,
    meta: meta(person),
    status: "active",
    beneficiary: { reference: `Patient/${person.patientId}` },
    subscriberId: person.memberId,
    payor: [{ display: "Example Prior Payer" }],
  };
}

function conditionResource(person: Person) {
  return {
    resourceType: "Condition",
    id: `cond-${person.patientId}`,
    meta: meta(person),
    clinicalStatus: {
      coding: [{
        system: "http://terminology.hl7.org/CodeSystem/condition-clinical",
        code: "active",
      }],
    },
    code: { text: person.condition },
    subject: { reference: `Patient/${person.patientId}` },
  };
}

function encounterResource(person: Person) {
  return {
    resourceType: "Encounter",
    id: `enc-${person.patientId}`,
    meta: meta(person),
    status: "finished",
    class: {
      system: "http://terminology.hl7.org/CodeSystem/v3-ActCode",
      code: "AMB",
      display: "ambulatory",
    },
    subject: { reference: `Patient/${person.patientId}` },
    period: { start: person.lastUpdated.slice(0, 10) },
  };
}

function observationResource(
  person: Person,
  obs: Person["observation"][number],
) {
  return {
    resourceType: "Observation",
    id: obs.id,
    meta: meta(person, obs.lastUpdated ?? person.lastUpdated),
    status: "final",
    code: {
      coding: [{
        system: "http://loinc.org",
        code: obs.code,
        display: obs.display,
      }],
      text: obs.display,
    },
    subject: { reference: `Patient/${person.patientId}` },
    valueQuantity: { value: obs.value, unit: obs.unit },
  };
}

function eobResource(person: Person, suffix: string) {
  return {
    resourceType: "ExplanationOfBenefit",
    id: `eob-${suffix}`,
    meta: meta(person),
    status: "active",
    type: {
      coding: [{
        system: "http://terminology.hl7.org/CodeSystem/claim-type",
        code: "professional",
      }],
    },
    use: "claim",
    patient: { reference: `Patient/${person.patientId}` },
    created: person.lastUpdated.slice(0, 10),
    insurer: { display: "Example Prior Payer" },
    provider: { display: "Example Clinic" },
    outcome: "complete",
    insurance: [{
      focal: true,
      coverage: { reference: `Coverage/cov-${person.patientId}` },
    }],
    item: [
      {
        sequence: 1,
        productOrService: { text: "Office visit" },
      },
    ],
  };
}

function documentResource(person: Person) {
  return {
    resourceType: "DocumentReference",
    id: `doc-${person.patientId}`,
    meta: meta(person),
    status: "current",
    type: { text: "Summary of episode note" },
    subject: { reference: `Patient/${person.patientId}` },
    date: person.lastUpdated,
    description: "Fictitious visit summary",
    content: [
      {
        attachment: {
          contentType: "text/plain",
          title: "Visit summary",
          data: "RXhhbXBsZSBub3Rl",
        },
      },
    ],
  };
}
