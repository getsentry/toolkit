import type {
  ExploreSavedQueryDefinition,
  ExploreSavedQueryWrite,
} from "../api-client/explore-saved-query";

export const organizationSlug = "test-org";
export const savedQueryId = "42";
export const collectionUrl = `https://sentry.io/api/0/organizations/${organizationSlug}/explore/saved/`;
export const detailUrl = `${collectionUrl}${savedQueryId}/`;
export const checkoutProjectUrl = `https://sentry.io/api/0/projects/${organizationSlug}/checkout/`;

export const spanDefinition = {
  name: "Checkout latency",
  dataset: "spans",
  projects: [123],
  statsPeriod: "24h",
  interval: "1h",
  environment: ["production"],
  query: [
    {
      mode: "aggregate",
      query: "span.op:http.server",
      aggregateField: [
        {
          yAxes: ["p95(span.duration)"],
          chartType: 0,
          transformations: ["fill(locf)", "smooth(sma,2)"],
        },
        {
          yAxes: ["p95(span.duration)"],
          chartType: 0,
          transformations: ["smooth(sma,3)"],
        },
      ],
    },
  ],
} satisfies ExploreSavedQueryDefinition;

export function savedQueryRecord(definition: ExploreSavedQueryWrite) {
  return {
    id: savedQueryId,
    expired: false,
    queryPriority: "normal",
    ...definition,
  };
}
