import { z } from "zod";

// Minimal, stateless HMAC-signed OAuth state utilities
// Format: `${signatureHex}.${base64(payloadJson)}`

// Safe envelope: keep the full downstream AuthRequest (+permissions) under `req`
// and include only iat/exp metadata at top-level to avoid collisions.
export const OAuthStateSchema = z.object({
  req: z.record(z.string(), z.unknown()),
  iat: z.number().int(),
  exp: z.number().int(),
});

export type OAuthState = z.infer<typeof OAuthStateSchema> & {
  req: Record<string, unknown>;
};

async function importKey(secret: string): Promise<CryptoKey> {
  if (!secret) {
    throw new Error(
      "COOKIE_SECRET is not defined. A secret key is required for signing state.",
    );
  }
  const enc = new TextEncoder();
  return await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function base64ToUtf8(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

async function signHex(key: CryptoKey, data: string): Promise<string> {
  const enc = new TextEncoder();
  const signatureBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    enc.encode(data),
  );
  return [...new Uint8Array(signatureBuffer)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function verifyHex(
  key: CryptoKey,
  signatureHex: string,
  data: string,
): Promise<boolean> {
  try {
    const enc = new TextEncoder();
    const hexPairs = signatureHex.match(/.{1,2}/g);
    if (!hexPairs) {
      // An empty signature can never match.
      return false;
    }
    const signatureBytes = new Uint8Array(
      hexPairs.map((byte) => Number.parseInt(byte, 16)),
    );
    return await crypto.subtle.verify(
      "HMAC",
      key,
      signatureBytes.buffer,
      enc.encode(data),
    );
  } catch {
    return false;
  }
}

export async function signState(
  payload: OAuthState,
  secret: string,
): Promise<string> {
  const key = await importKey(secret);
  const json = JSON.stringify(payload);
  const sig = await signHex(key, json);
  // Using UTF-8 safe base64 encoding to handle non-Latin1 characters
  const b64 = utf8ToBase64(json);
  return `${sig}.${b64}`;
}

export async function verifyAndParseState(
  compact: string,
  secret: string,
): Promise<OAuthState> {
  const [sig, b64] = compact.split(".");
  if (!sig || !b64) {
    throw new Error("Invalid state format");
  }
  const json = base64ToUtf8(b64);
  const key = await importKey(secret);
  const ok = await verifyHex(key, sig, json);
  if (!ok) {
    throw new Error("Invalid state signature");
  }
  const parsed = OAuthStateSchema.parse(JSON.parse(json));
  const now = Date.now();
  if (parsed.exp <= now) {
    throw new Error("State expired");
  }
  return parsed;
}

// Encrypted state for values the browser must carry but never read, such as
// the upstream Sentry token between the callback and the consent decision.
// Format: `${base64(iv)}.${base64(ciphertext)}`, AES-GCM with a key derived
// from the cookie secret.
const SEAL_KEY_INFO = "sentry-mcp/sealed-state/v1";

async function importSealKey(secret: string): Promise<CryptoKey> {
  if (!secret) {
    throw new Error(
      "COOKIE_SECRET is not defined. A secret key is required for sealing state.",
    );
  }
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(),
      info: new TextEncoder().encode(SEAL_KEY_INFO),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function sealState(
  payload: OAuthState,
  secret: string,
): Promise<string> {
  const key = await importSealKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  return `${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(ciphertext))}`;
}

export async function openSealedState(
  compact: string,
  secret: string,
): Promise<OAuthState> {
  const [ivB64, ciphertextB64] = compact.split(".");
  if (!ivB64 || !ciphertextB64) {
    throw new Error("Invalid sealed state format");
  }
  const key = await importSealKey(secret);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(ivB64) },
      key,
      base64ToBytes(ciphertextB64),
    );
  } catch {
    throw new Error("Invalid sealed state");
  }
  const parsed = OAuthStateSchema.parse(
    JSON.parse(new TextDecoder().decode(plaintext)),
  );
  if (parsed.exp <= Date.now()) {
    throw new Error("State expired");
  }
  return parsed;
}
