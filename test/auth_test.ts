import { readAuthSettings } from "../src/config.ts";
import { assert, assertEquals } from "./assert.ts";
import { makeApp, readJson, repoPath, request } from "./helpers.ts";

const enabled = {
  enabled: true,
  clientId: "harness",
  clientSecret: "harness-secret",
  tokenTtlSeconds: 10,
};

Deno.test("AUTH_ENABLED defaults off and rejects a missing secret", () => {
  assertEquals(readAuthSettings(() => undefined).enabled, false);
  assertEquals(
    readAuthSettings((name) => name === "AUTH_ENABLED" ? "off" : undefined)
      .enabled,
    false,
  );
  let failed = false;
  try {
    readAuthSettings((name) => name === "AUTH_ENABLED" ? "true" : undefined);
  } catch (error) {
    failed = true;
    assert(
      error instanceof Error && error.message.includes("OAUTH_CLIENT_ID"),
      String(error),
    );
  }
  assert(failed, "expected missing client credentials to throw");
  const settings = readAuthSettings((name) => {
    if (name === "AUTH_ENABLED") return "yes";
    if (name === "OAUTH_CLIENT_ID") return "harness";
    if (name === "OAUTH_CLIENT_SECRET") return "harness-secret";
    if (name === "OAUTH_TOKEN_TTL_SECONDS") return "120";
    return undefined;
  });
  assertEquals(settings, {
    enabled: true,
    clientId: "harness",
    clientSecret: "harness-secret",
    tokenTtlSeconds: 120,
  });
});

Deno.test("auth off leaves FHIR open and hides the token endpoint", async () => {
  const { app, cleanup } = await makeApp();
  try {
    const open = await app.handle(request("/fhir/metadata"));
    assertEquals(open.status, 200);
    const token = await app.handle(request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body:
        "grant_type=client_credentials&client_id=harness&client_secret=harness-secret",
    }));
    assertEquals(token.status, 404);
    const body = await readJson(token);
    assertEquals(body.error, "access_denied");
  } finally {
    await cleanup();
  }
});

Deno.test("client credentials mint a bearer token that unlocks FHIR and files", async () => {
  let now = new Date("2026-12-03T18:00:00.000Z");
  const { app, logger, cleanup } = await makeApp({
    auth: enabled,
    polls: [2],
    now: () => now,
  });
  try {
    const blocked = await app.handle(request("/fhir/Group/$bulk-member-match", {
      method: "POST",
      headers: { prefer: "respond-async" },
      body: await Deno.readTextFile(
        repoPath("examples", "bulk-member-match-request.json"),
      ),
    }));
    assertEquals(blocked.status, 401);
    assertEquals(
      blocked.headers.get("www-authenticate"),
      'Bearer realm="fhir"',
    );

    const metadata = await app.handle(request("/fhir/metadata"));
    assertEquals(metadata.status, 200);
    const health = await app.handle(request("/health"));
    assertEquals(health.status, 200);

    const badSecret = await app.handle(request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body:
        "grant_type=client_credentials&client_id=harness&client_secret=nope",
    }));
    assertEquals(badSecret.status, 401);
    const badBody = await readJson(badSecret);
    assertEquals(badBody.error, "invalid_client");

    const unsupported = await app.handle(request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body:
        "grant_type=password&client_id=harness&client_secret=harness-secret",
    }));
    assertEquals(unsupported.status, 400);
    assertEquals((await readJson(unsupported)).error, "unsupported_grant_type");

    const basic = btoa("harness:harness-secret");
    const issued = await app.handle(request("/oauth/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${basic}`,
      },
      body: "grant_type=client_credentials",
    }));
    assertEquals(issued.status, 200);
    assertEquals(issued.headers.get("cache-control"), "no-store");
    const token = await readJson(issued);
    assertEquals(token.token_type, "Bearer");
    assertEquals(token.expires_in, 10);
    assert(
      typeof token.access_token === "string" && token.access_token.length >= 32,
      "missing access_token",
    );
    const accessToken = token.access_token as string;

    const serialized = JSON.stringify(logger.entries);
    assert(!serialized.includes("harness-secret"), serialized);
    assert(!serialized.includes(accessToken), serialized);

    const kickoff = await app.handle(request("/fhir/Group/$bulk-member-match", {
      method: "POST",
      headers: {
        prefer: "respond-async",
        authorization: `Bearer ${accessToken}`,
      },
      body: await Deno.readTextFile(
        repoPath("examples", "bulk-member-match-request.json"),
      ),
    }));
    assertEquals(kickoff.status, 202);
    const location = kickoff.headers.get("content-location") ?? "";
    const status = await app.handle(
      new Request(location, {
        headers: { authorization: `Bearer ${accessToken}` },
      }),
    );
    assertEquals(status.status, 200);
    const manifest = await readJson(status);
    assertEquals(manifest.requiresAccessToken, true);
    const fileUrl = (manifest.output as { url: string }[])[0].url;

    const bareFile = await app.handle(new Request(fileUrl));
    assertEquals(bareFile.status, 401);
    const authedFile = await app.handle(
      new Request(fileUrl, {
        headers: { authorization: `Bearer ${accessToken}` },
      }),
    );
    assertEquals(authedFile.status, 200);

    now = new Date(now.getTime() + 11_000);
    const expired = await app.handle(
      new Request(fileUrl, {
        headers: { authorization: `Bearer ${accessToken}` },
      }),
    );
    assertEquals(expired.status, 401);
  } finally {
    await cleanup();
  }
});
