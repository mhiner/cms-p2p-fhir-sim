import { TokenStore } from "./auth.ts";
import { HttpError, OAuthError } from "./errors.ts";
import { readCriteriaDir } from "./fhir/match.ts";
import {
  type AppContext,
  type AppOptions,
  authSettings,
} from "./handlers/context.ts";
import { fromError, outcome } from "./http.ts";
import { buildRoutes, type Route } from "./routes.ts";
import { GroupStore, JobStore } from "./store.ts";
import type { HandlerResult } from "./types.ts";

export type { AppOptions };

export class App {
  private routes: Route[];
  private ctx: AppContext;

  constructor(
    options: AppOptions,
    groups: GroupStore,
    jobs: JobStore,
  ) {
    this.ctx = {
      options,
      groups,
      jobs,
      tokens: new TokenStore(),
      now: () => options.now?.() ?? new Date(),
    };
    this.routes = buildRoutes(this.ctx);
  }

  async handle(req: Request): Promise<Response> {
    const started = performance.now();
    const url = new URL(req.url);
    let result: HandlerResult;
    try {
      result = await this.route(req, url);
    } catch (error) {
      result = fromError(error);
      if (!(error instanceof HttpError) && !(error instanceof OAuthError)) {
        this.ctx.options.logger.error("unhandled", {
          method: req.method,
          path: url.pathname,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const response = result.response;
    this.ctx.options.logger.info("request", {
      method: req.method,
      path: url.pathname,
      query: redactQuery(url.search),
      status: response.status,
      durationMs: Math.round(performance.now() - started),
      authorization: req.headers.get("authorization") ? "present" : "absent",
      ...result.log,
    });
    return response;
  }

  private async route(req: Request, url: URL): Promise<HandlerResult> {
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (this.requiresBearer(req.method, path)) this.requireBearer(req);
    for (const route of this.routes) {
      if (route.method !== req.method) continue;
      const match = path.match(route.pattern);
      if (!match) continue;
      return await route.handler(req, url, match);
    }
    if (path.startsWith("/fhir")) {
      return outcome(404, "not-found", `No route for ${req.method} ${path}`);
    }
    return {
      response: new Response("Not found\n", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
      }),
    };
  }

  private requiresBearer(method: string, path: string): boolean {
    if (!authSettings(this.ctx.options).enabled) return false;
    if (path === "/health" || path === "/") return false;
    if (method === "GET" && path === "/fhir/metadata") return false;
    if (path === "/oauth/token") return false;
    return path.startsWith("/fhir") || path.startsWith("/external-files");
  }

  private requireBearer(req: Request): void {
    const header = req.headers.get("authorization") ?? "";
    const match = header.match(/^Bearer\s+(\S+)$/i);
    if (!match || !this.ctx.tokens.valid(match[1], this.ctx.now())) {
      throw new HttpError(
        401,
        "Bearer token is missing, invalid, or expired",
        "security",
      );
    }
  }
}

export async function createApp(options: AppOptions): Promise<App> {
  await readCriteriaDir(options.criteriaDir);
  await Deno.stat(options.memberNdjsonDir);
  await Deno.mkdir(options.outputDir, { recursive: true });
  const groups = new GroupStore(options.groupsDir);
  await groups.load();
  const jobs = new JobStore();
  return new App(options, groups, jobs);
}

function redactQuery(search: string): string | undefined {
  if (!search) return undefined;
  const params = new URLSearchParams(search);
  if (params.has("client_secret")) params.set("client_secret", "[redacted]");
  const text = params.toString();
  return text ? `?${text}` : undefined;
}
