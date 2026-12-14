import { describe, expect, it } from "vitest";
import { findClientMetadataNonconformances } from "./client-metadata-conformance";

const CLIENT_ID = "https://client.example.com/oauth/client.json";

const VALID_DOCUMENT = {
  client_id: CLIENT_ID,
  client_name: "Example Client",
  redirect_uris: ["http://127.0.0.1/callback"],
};

function find({
  metadataUrl = CLIENT_ID,
  document = VALID_DOCUMENT,
  contentType = "application/json",
  redirectedTo,
}: {
  metadataUrl?: string;
  document?: unknown;
  contentType?: string | null;
  redirectedTo?: string;
} = {}) {
  const headers = new Headers();
  if (contentType !== null) {
    headers.set("Content-Type", contentType);
  }
  const response = new Response(null, { status: 200, headers });
  if (redirectedTo) {
    Object.defineProperty(response, "redirected", { value: true });
    Object.defineProperty(response, "url", { value: redirectedTo });
  }
  return findClientMetadataNonconformances({
    metadataUrl,
    response,
    document,
  });
}

describe("findClientMetadataNonconformances", () => {
  it("finds nothing for a conforming document", () => {
    expect(find()).toEqual([]);
  });

  it("accepts a JSON media type with parameters or a +json suffix", () => {
    expect(find({ contentType: "application/json; charset=utf-8" })).toEqual(
      [],
    );
    expect(find({ contentType: "application/client-metadata+json" })).toEqual(
      [],
    );
  });

  it("finds a followed redirect", () => {
    expect(
      find({ redirectedTo: "https://cdn.example.net/client.json" }),
    ).toEqual(["redirect_followed"]);
  });

  it("finds a fetch whose final URL differs from the client ID", () => {
    const response = new Response(null, {
      headers: { "Content-Type": "application/json" },
    });
    Object.defineProperty(response, "url", {
      value: "https://cdn.example.net/client.json",
    });
    expect(
      findClientMetadataNonconformances({
        metadataUrl: CLIENT_ID,
        response,
        document: VALID_DOCUMENT,
      }),
    ).toEqual(["redirect_followed"]);
  });

  it("finds client ID URL shape problems", () => {
    expect(find({ metadataUrl: "https://client.example.com/" })).toEqual([
      "root_path",
    ]);
    expect(
      find({ metadataUrl: "https://client.example.com/client.json?v=2" }),
    ).toEqual(["query_component"]);
  });

  it("finds a missing or non-JSON content type", () => {
    expect(find({ contentType: "text/plain" })).toEqual([
      "non_json_content_type",
    ]);
    expect(find({ contentType: null })).toEqual(["non_json_content_type"]);
  });

  it("finds a document with both jwks and jwks_uri", () => {
    expect(
      find({
        document: {
          ...VALID_DOCUMENT,
          jwks: { keys: [] },
          jwks_uri: "https://client.example.com/jwks.json",
        },
      }),
    ).toEqual(["jwks_and_jwks_uri"]);
  });
});
