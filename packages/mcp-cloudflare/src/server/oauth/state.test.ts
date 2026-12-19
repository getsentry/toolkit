import { describe, expect, it } from "vitest";
import {
  openSealedState,
  sealState,
  signState,
  verifyAndParseState,
  type OAuthState,
} from "./state";

const TEST_SECRET = "test-secret";

describe("OAuth state", () => {
  it("round-trips Unicode request data", async () => {
    const payload: OAuthState = {
      req: {
        oauthReqInfo: {
          clientId: "日本語-client-🚀",
          redirectUri: "https://example.com/callback",
          scope: ["read"],
        },
      },
      iat: Date.now(),
      exp: Date.now() + 60_000,
    };

    const signedState = await signState(payload, TEST_SECRET);

    await expect(
      verifyAndParseState(signedState, TEST_SECRET),
    ).resolves.toEqual(payload);
  });
});

describe("sealed state", () => {
  const payload = (exp = Date.now() + 60_000): OAuthState => ({
    req: { upstream: { access_token: "secret-token", user: "日本語-🚀" } },
    iat: Date.now(),
    exp,
  });

  it("round-trips without exposing the payload", async () => {
    const value = payload();
    const sealed = await sealState(value, TEST_SECRET);

    expect(sealed).not.toContain(btoa("secret-token"));
    expect(atob(sealed.split(".")[1]!)).not.toContain("secret-token");
    await expect(openSealedState(sealed, TEST_SECRET)).resolves.toEqual(value);
  });

  it("uses a fresh IV for every seal", async () => {
    const value = payload();
    expect(await sealState(value, TEST_SECRET)).not.toBe(
      await sealState(value, TEST_SECRET),
    );
  });

  it("rejects a tampered ciphertext", async () => {
    const [iv, ciphertext] = (await sealState(payload(), TEST_SECRET)).split(
      ".",
    );
    const bytes = Uint8Array.from(atob(ciphertext!), (c) => c.charCodeAt(0));
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;

    await expect(
      openSealedState(
        `${iv}.${btoa(String.fromCharCode(...bytes))}`,
        TEST_SECRET,
      ),
    ).rejects.toThrow("Invalid sealed state");
  });

  it("rejects another secret", async () => {
    const sealed = await sealState(payload(), TEST_SECRET);
    await expect(openSealedState(sealed, "other-secret")).rejects.toThrow(
      "Invalid sealed state",
    );
  });

  it("rejects expired state", async () => {
    const sealed = await sealState(payload(Date.now() - 1), TEST_SECRET);
    await expect(openSealedState(sealed, TEST_SECRET)).rejects.toThrow(
      "State expired",
    );
  });

  it("does not accept a signed state as sealed", async () => {
    const signed = await signState(payload(), TEST_SECRET);
    await expect(openSealedState(signed, TEST_SECRET)).rejects.toThrow();
  });
});
