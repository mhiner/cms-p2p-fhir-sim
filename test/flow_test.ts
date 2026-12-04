import { join } from "node:path";

import { assert, assertEquals } from "./assert.ts";
import { makeApp, ndjson, readJson, repoPath, request } from "./helpers.ts";

const prefer = { prefer: "respond-async" };

Deno.test("bulk member match then export and external ndjson files", async (t) => {
  const { app, logger, outputDir, cleanup } = await makeApp({ polls: [2, 3] });
  try {
    const example = await Deno.readTextFile(
      repoPath("examples", "bulk-member-match-request.json"),
    );

    let matchedGroupId = "";
    let matchJob = "";
    await t.step("kickoff returns a fictitious matched group id", async () => {
      const response = await app.handle(
        request("/fhir/Group/$bulk-member-match", {
          method: "POST",
          headers: prefer,
          body: example,
        }),
      );
      assertEquals(response.status, 202);
      matchedGroupId = response.headers.get("x-matched-group-id") ?? "";
      assert(/^[a-f0-9]{32}$/.test(matchedGroupId), matchedGroupId);
      const location = response.headers.get("content-location") ?? "";
      assert(
        location.endsWith(
          `/fhir/Group/$bulk-member-match-status/${location.split("/").pop()}`,
        ),
        location,
      );
      matchJob = location.split("/").pop() ?? "";
      const summary = logger.entries.find((entry) =>
        entry.message === "bulk-member-match"
      );
      assertEquals(summary?.fields.matched, 3);
      assertEquals(summary?.fields.notMatched, 1);
      assertEquals(summary?.fields.consentConstrained, 0);
    });

    await t.step(
      "the first match status call returns group files",
      async () => {
        const response = await app.handle(
          request(`/fhir/Group/$bulk-member-match-status/${matchJob}`),
        );
        assertEquals(response.status, 200);
        assertEquals(
          response.headers.get("x-matched-group-id"),
          matchedGroupId,
        );
        const manifest = await readJson(response);
        const output = manifest.output as {
          type: string;
          url: string;
          count: number;
        }[];
        const types = output.map((file) => file.url.split("/").pop());
        assert(types.includes("MatchedMembers.ndjson"), JSON.stringify(types));
        assert(
          types.includes("NonMatchedMembers.ndjson"),
          JSON.stringify(types),
        );
        assert(types.includes("Parameters.ndjson"), JSON.stringify(types));
        assert(
          !types.includes("ConsentConstrainedMembers.ndjson"),
          JSON.stringify(types),
        );
        for (const file of output) {
          const url = new URL(file.url);
          assert(
            url.pathname.startsWith(`/external-files/${matchJob}/`),
            file.url,
          );
          assert(!url.pathname.startsWith("/fhir/"), file.url);
        }
        const parametersUrl = output.find((file) =>
          file.url.endsWith("Parameters.ndjson")
        )?.url;
        assert(parametersUrl, "parameters file missing");
        const [parameters] = ndjson(
          await (await app.handle(new Request(parametersUrl))).text(),
        );
        assertEquals(parameters.resourceType, "Parameters");
        const matchedUrl = output.find((file) =>
          file.url.endsWith("MatchedMembers.ndjson")
        )?.url;
        assert(matchedUrl, "matched file missing");
        const fileResponse = await app.handle(new Request(matchedUrl));
        assertEquals(fileResponse.status, 200);
        assertEquals(
          fileResponse.headers.get("content-type"),
          "application/fhir+ndjson",
        );
        const [group] = ndjson(await fileResponse.text());
        assertEquals(group.id, matchedGroupId);
        assertEquals(group.resourceType, "Group");
        const references = memberReferences(group);
        assertEquals(references.sort(), [
          "Patient/1001",
          "Patient/2002",
          "Patient/4004",
        ]);
        const logged = logger.entries.filter((entry) =>
          entry.message === "request" &&
          entry.fields.path ===
            `/external-files/${matchJob}/MatchedMembers.ndjson` &&
          entry.fields.status === 200
        );
        assertEquals(logged.length, 1);
      },
    );

    await t.step(
      "the matched group can be read and a non-match group cannot be exported",
      async () => {
        const groupResponse = await app.handle(
          request(`/fhir/Group/${matchedGroupId}`),
        );
        assertEquals(groupResponse.status, 200);
        const group = await readJson(groupResponse);
        assertEquals(group.id, matchedGroupId);
        const search = await app.handle(request("/fhir/Group"));
        const bundle = await readJson(search);
        assertEquals(bundle.resourceType, "Bundle");
        assert(
          (bundle.total as number) >= 2,
          "expected matched and non-matched groups",
        );

        const nonMatch = await app.handle(request(
          `/external-files/${matchJob}/NonMatchedMembers.ndjson`,
        ));
        const [nonGroup] = ndjson(await nonMatch.text());
        const denied = await app.handle(
          request(`/fhir/Group/${nonGroup.id}/$export`, { headers: prefer }),
        );
        assertEquals(denied.status, 400);
      },
    );

    let exportJob = "";
    await t.step(
      "$davinci-data-export waits two polls, then serves concatenated files",
      async () => {
        const body = await Deno.readTextFile(
          repoPath("examples", "davinci-data-export-request.json"),
        );
        const kickoff = await app.handle(
          request(`/fhir/Group/${matchedGroupId}/$davinci-data-export`, {
            method: "POST",
            headers: prefer,
            body,
          }),
        );
        assertEquals(kickoff.status, 202);
        const location = kickoff.headers.get("content-location") ?? "";
        assert(
          location.includes(
            `/fhir/Group/${matchedGroupId}/$davinci-data-export-status/`,
          ),
          location,
        );
        exportJob = location.split("/").pop() ?? "";

        const first = await app.handle(new Request(location));
        assertEquals(first.status, 202);
        assertEquals(first.headers.get("x-progress"), "processing poll 1 of 2");
        assertEquals(first.headers.get("retry-after"), "1");
        const second = await app.handle(new Request(location));
        assertEquals(second.status, 202);
        assertEquals(
          second.headers.get("x-progress"),
          "processing poll 2 of 2",
        );
        const third = await app.handle(new Request(location));
        assertEquals(third.status, 200);
        const manifest = await readJson(third);
        assertEquals(manifest.requiresAccessToken, false);
        assertEquals(
          manifest.request,
          `http://localhost/fhir/Group/${matchedGroupId}/$davinci-data-export`,
        );
        const output = manifest.output as {
          type: string;
          url: string;
          count: number;
        }[];
        const byType = Object.fromEntries(
          output.map((file) => [file.type, file]),
        );
        assertEquals(byType.Patient.count, 3);
        assertEquals(byType.ExplanationOfBenefit.count, 4);
        assertEquals(byType.DocumentReference.count, 1);
        assertEquals(byType.Observation.count, 4);
        assert(!byType.Patient.url.includes("/fhir/"), byType.Patient.url);

        const patients = await app.handle(new Request(byType.Patient.url));
        const patientBody = await patients.text();
        const onDisk = await Deno.readTextFile(
          join(outputDir, exportJob, "Patient.ndjson"),
        );
        assertEquals(patientBody, onDisk);
        const ids = ndjson(patientBody).map((resource) => resource.id);
        assertEquals(ids, ["1001", "2002", "4004"]);
        assert(
          !patientBody.includes('"id":"3003"'),
          "unmatched patient data was exported",
        );

        const docs = ndjson(
          await (await app.handle(new Request(byType.DocumentReference.url)))
            .text(),
        );
        assertEquals(docs.map((resource) => resource.id), ["doc-1001"]);

        const fileLog = logger.entries.find((entry) =>
          entry.message === "request" &&
          entry.fields.file === "Patient.ndjson" &&
          entry.fields.jobId === exportJob
        );
        assert(fileLog, "file download was not logged");
        assertEquals(fileLog?.fields.status, 200);
      },
    );

    await t.step(
      "$export honors _type and _since and a later poll repeats the manifest",
      async () => {
        const kickoff = await app.handle(request(
          `/fhir/Group/${matchedGroupId}/$export?_type=Observation&_since=2024-01-01T00:00:00Z`,
          { headers: prefer },
        ));
        assertEquals(kickoff.status, 202);
        const location = kickoff.headers.get("content-location") ?? "";
        assert(location.includes(`/$export-status/`), location);
        for (let i = 0; i < 3; i++) {
          const polling = await app.handle(new Request(location));
          assertEquals(polling.status, 202, `poll ${i + 1}`);
        }
        const done = await app.handle(new Request(location));
        assertEquals(done.status, 200);
        const again = await app.handle(new Request(location));
        assertEquals(again.status, 200);
        const manifest = await readJson(done);
        const output = manifest.output as {
          type: string;
          url: string;
          count: number;
        }[];
        assertEquals(output.map((file) => file.type), ["Observation"]);
        assertEquals(output[0].count, 2);
        const observations = ndjson(
          await (await app.handle(new Request(output[0].url))).text(),
        );
        assertEquals(observations.map((resource) => resource.id).sort(), [
          "obs-1001-new",
          "obs-2002",
        ]);
      },
    );

    await t.step(
      "a patient filter drops everyone else and reports unknown members",
      async () => {
        const kickoff = await app.handle(
          request(`/fhir/Group/${matchedGroupId}/$davinci-data-export`, {
            method: "POST",
            headers: prefer,
            body: JSON.stringify({
              resourceType: "Parameters",
              parameter: [
                {
                  name: "exportType",
                  valueCanonical: "hl7.fhir.us.davinci-pdex#payertopayer",
                },
                { name: "_type", valueString: "Patient" },
                {
                  name: "patient",
                  valueReference: { reference: "Patient/1001" },
                },
                {
                  name: "patient",
                  valueReference: { reference: "Patient/9999" },
                },
              ],
            }),
          }),
        );
        const location = kickoff.headers.get("content-location") ?? "";
        let manifestResponse: Response | undefined;
        for (let i = 0; i < 5; i++) {
          const polling = await app.handle(new Request(location));
          if (polling.status === 200) {
            manifestResponse = polling;
            break;
          }
        }
        assert(manifestResponse, "export did not complete");
        const manifest = await readJson(manifestResponse);
        const output = manifest.output as {
          type: string;
          url: string;
          count: number;
        }[];
        const errors = manifest.error as { type: string; url: string }[];
        assertEquals(output.length, 1);
        assertEquals(output[0].count, 1);
        const patients = ndjson(
          await (await app.handle(new Request(output[0].url))).text(),
        );
        assertEquals(patients.map((resource) => resource.id), ["1001"]);
        assertEquals(errors.length, 1);
        const outcomes = ndjson(
          await (await app.handle(new Request(errors[0].url))).text(),
        );
        const diagnostics = JSON.stringify(outcomes);
        assert(diagnostics.includes("Patient/9999"), diagnostics);
      },
    );

    await t.step(
      "deleting a job removes the files and later requests are 404",
      async () => {
        const kickoff = await app.handle(
          request(`/fhir/Group/${matchedGroupId}/$export?_type=Patient`, {
            headers: prefer,
          }),
        );
        const location = kickoff.headers.get("content-location") ?? "";
        const job = location.split("/").pop() ?? "";
        let fileUrl = "";
        for (let i = 0; i < 5; i++) {
          const polling = await app.handle(new Request(location));
          if (polling.status === 200) {
            const manifest = await readJson(polling);
            fileUrl = (manifest.output as { url: string }[])[0].url;
            break;
          }
        }
        assert(fileUrl, "missing file url");
        const deleted = await app.handle(
          new Request(location, { method: "DELETE" }),
        );
        assertEquals(deleted.status, 202);
        const after = await app.handle(new Request(location));
        assertEquals(after.status, 404);
        const file = await app.handle(new Request(fileUrl));
        assertEquals(file.status, 404);
        let exists = true;
        try {
          await Deno.stat(join(outputDir, job));
        } catch (error) {
          if (error instanceof Deno.errors.NotFound) exists = false;
          else throw error;
        }
        assert(!exists, "output directory was not removed");
      },
    );
  } finally {
    await cleanup();
  }
});

Deno.test("kickoff validates prefer, output format, export type, and group id", async () => {
  const { app, cleanup } = await makeApp();
  try {
    const missingPrefer = await app.handle(
      new Request("http://localhost/fhir/Group/$bulk-member-match", {
        method: "POST",
        headers: { "content-type": "application/fhir+json" },
        body: await Deno.readTextFile(
          repoPath("examples", "bulk-member-match-request.json"),
        ),
      }),
    );
    assertEquals(missingPrefer.status, 400);
    const format = await app.handle(
      request("/fhir/Group/abc/$export?_outputFormat=application/xml", {
        headers: prefer,
      }),
    );
    assertEquals(format.status, 406);
    const badType = await app.handle(
      request("/fhir/Group/abc/$davinci-data-export", {
        method: "POST",
        headers: prefer,
        body: JSON.stringify({
          resourceType: "Parameters",
          parameter: [{
            name: "exportType",
            valueCanonical: "http://example.org/other",
          }],
        }),
      }),
    );
    assertEquals(badType.status, 400);
    const unknown = await app.handle(
      request("/fhir/Group/abc/$export", { headers: prefer }),
    );
    assertEquals(unknown.status, 404);
  } finally {
    await cleanup();
  }
});

Deno.test("authorization values are not written to the request log", async () => {
  const { app, logger, cleanup } = await makeApp();
  try {
    await app.handle(
      new Request("http://localhost/health", {
        headers: { authorization: "Bearer super-secret-token" },
      }),
    );
    const serialized = JSON.stringify(logger.entries);
    assert(!serialized.includes("super-secret-token"), serialized);
    assertEquals(logger.entries.at(-1)?.fields.authorization, "present");
  } finally {
    await cleanup();
  }
});

Deno.test("the harness answers health and capability over a real socket", async () => {
  const { app, cleanup } = await makeApp();
  const controller = new AbortController();
  const server = Deno.serve({
    port: 0,
    hostname: "127.0.0.1",
    signal: controller.signal,
    onListen() {},
    handler: (req) => app.handle(req),
  });
  try {
    const port = server.addr.port;
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    assertEquals(health.status, 200);
    const metadata = await fetch(`http://127.0.0.1:${port}/fhir/metadata`);
    const body = await metadata.json();
    assertEquals(body.resourceType, "CapabilityStatement");
    assertEquals(body.fhirVersion, "4.0.1");
  } finally {
    controller.abort();
    await server.finished;
    await cleanup();
  }
});

function memberReferences(group: Record<string, unknown>): string[] {
  const members = Array.isArray(group.member) ? group.member : [];
  return members.flatMap((member) => {
    if (!member || typeof member !== "object" || !("entity" in member)) {
      return [];
    }
    const entity = (member as { entity?: { reference?: string } }).entity;
    return entity?.reference ? [entity.reference] : [];
  });
}
