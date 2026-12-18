#!/usr/bin/env node
/**
 * Creates the demo project in a Sentry organization (or reuses it) and prints
 * the environment the other demo steps need.
 *
 *   SENTRY_URL=... SENTRY_AUTH_TOKEN=... SENTRY_ORG=... node setup-project.mjs
 *
 * Environment: SENTRY_URL (default https://sentry.io), SENTRY_AUTH_TOKEN and
 * SENTRY_ORG (required), SENTRY_TEAM (default: the org's first team),
 * SENTRY_PROJECT (default checkout-demo). The token needs org:read,
 * team:read, project:read, project:write and event:read.
 */
const baseUrl = (process.env.SENTRY_URL ?? "https://sentry.io").replace(
  /\/$/,
  "",
);
const token = process.env.SENTRY_AUTH_TOKEN;
const org = process.env.SENTRY_ORG;
const projectSlug = process.env.SENTRY_PROJECT ?? "checkout-demo";

if (!token || !org) {
  console.error(
    "Set SENTRY_AUTH_TOKEN and SENTRY_ORG (and SENTRY_URL for a box).",
  );
  process.exit(2);
}

async function api(method, path, body) {
  const response = await fetch(`${baseUrl}/api/0${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body && { "Content-Type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

let team = process.env.SENTRY_TEAM;
if (!team) {
  const teams = await api("GET", `/organizations/${org}/teams/`);
  if (teams.status !== 200 || teams.data.length === 0) {
    console.error(
      `Could not list teams in ${org}: ${teams.status} ${JSON.stringify(teams.data)}`,
    );
    process.exit(1);
  }
  team = teams.data[0].slug;
}

const created = await api("POST", `/teams/${org}/${team}/projects/`, {
  name: projectSlug,
  slug: projectSlug,
  platform: "javascript",
});
if (created.status === 201) {
  console.error(`created project ${org}/${projectSlug} for team ${team}`);
} else if (created.status === 409) {
  console.error(`project ${org}/${projectSlug} already exists, reusing it`);
} else {
  console.error(
    `Could not create the project: ${created.status} ${JSON.stringify(created.data)}`,
  );
  process.exit(1);
}

const keys = await api("GET", `/projects/${org}/${projectSlug}/keys/`);
const dsn = keys.data?.find((key) => key.isActive)?.dsn?.public;
if (!dsn) {
  console.error(
    `Could not read the project's DSN: ${keys.status} ${JSON.stringify(keys.data)}`,
  );
  process.exit(1);
}

console.log(`export SENTRY_ORG=${org}`);
console.log(`export SENTRY_PROJECT=${projectSlug}`);
console.log(`export SENTRY_DSN=${dsn}`);
console.log("export SENTRY_RELEASE=demo@1.0.0");
