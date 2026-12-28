/**
 * Mounts Sentry API operations on the Local daemon by their `@sentry/api`
 * name. The path and the query parameters come from the SDK's catalog, and the
 * types of the request and the answer from its routes, so the daemon answers
 * the requests that the SDK sends in the shape that it reads.
 */

import type { ApiRoutes } from "@sentry/api";
import type { Hono, HonoRequest } from "hono";
import {
  type ApiEndpoint,
  type ApiQueryParameter,
  getAllEndpoints,
} from "../../lib/api-schema.js";

/** Status, body, and extra headers of a route. */
export type LocalApiResponse<T = unknown> = {
  readonly status: number;
  readonly body: T | { detail: string };
  readonly headers?: Readonly<Record<string, string>>;
};

type GetRoute = {
  [Path in keyof ApiRoutes]: ApiRoutes[Path] extends { GET: infer Route }
    ? Route
    : never;
}[keyof ApiRoutes];

/** `@sentry/api` name of a GET operation. */
type Operation = GetRoute["operation"];

type RouteOf<Name extends Operation> = Extract<GetRoute, { operation: Name }>;

type DataOf<Name extends Operation> = RouteOf<Name>["data"];

/** What an operation answers with a 200, as the SDK types it. */
type AnswerOf<Name extends Operation> = RouteOf<Name>["responses"] extends {
  200: infer Body;
}
  ? Body
  : never;

/** What an operation's request holds, as the SDK types it. */
type OperationRequest<Name extends Operation> = {
  readonly path: NonNullable<DataOf<Name>["path"]>;
  readonly query: NonNullable<DataOf<Name>["query"]>;
  readonly url: string;
};

export function respond(response: LocalApiResponse): Response {
  return Response.json(response.body, {
    status: response.status,
    ...(response.headers && { headers: response.headers }),
  });
}

/** Mount a GET operation, such as `listOrganizationEvents`. */
export function serve<Name extends Operation>(
  app: Hono,
  name: Name,
  handle: (request: OperationRequest<Name>) => LocalApiResponse<AnswerOf<Name>>,
): void {
  const { path, queryParameters = [] } = endpointOf(name);
  app.get(path.replaceAll(/\{(\w+)\}/g, ":$1"), (c) => {
    const query = readQuery(c.req, queryParameters);
    const missing = queryParameters.find(
      (parameter) => parameter.required && !(parameter.name in query),
    );
    if (missing) {
      return respond({
        status: 400,
        body: { detail: `Query parameter '${missing.name}' is required.` },
      });
    }
    return respond(
      handle({
        path: c.req.param(),
        query,
        url: c.req.url,
      } as unknown as OperationRequest<Name>),
    );
  });
}

function endpointOf(name: Operation): ApiEndpoint {
  const endpoint = getAllEndpoints().find(({ fn }) => fn === name);
  if (!endpoint) {
    throw new Error(`@sentry/api has no operation '${name}'.`);
  }
  return endpoint;
}

/** The parameters a request sends, in the types the catalog gives them. */
function readQuery(
  req: HonoRequest,
  parameters: readonly ApiQueryParameter[],
): Record<string, unknown> {
  const query: Record<string, unknown> = {};
  for (const { name, type } of parameters) {
    const values = req.queries(name);
    const value = values?.[0];
    if (value === undefined) continue;
    switch (type) {
      case "array":
        query[name] = values;
        break;
      case "integer":
      case "number":
        query[name] = Number(value);
        break;
      case "boolean":
        query[name] = value === "true";
        break;
      default:
        query[name] = value;
    }
  }
  return query;
}
