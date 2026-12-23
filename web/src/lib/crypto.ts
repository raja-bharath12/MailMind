import crypto from "crypto";

const HKDF_SALT = Buffer.from("MailMind-KDF-Salt-v2", "utf8");
const INFO_TOKEN_ENC = Buffer.from("mailmind:token-aes256gcm:v2", "utf8");
const INFO_OAUTH_TX_ENC = Buffer.from("mailmind:oauth-tx-aes256gcm:v2", "utf8");
const INFO_SESSION_MAC = Buffer.from("mailmind:session-hmac-sha512:v2", "utf8");
const INFO_HASH_KEY = Buffer.from("mailmind:identifier-hmac-sha512:v2", "utf8");

function getMasterKeyBytes(envName: string): Buffer {
  const raw = process.env[envName]?.trim() ?? "";
  if (raw.length < 32) {
    throw new Error(`${envName} must be set to a random 32-byte hex string`);
  }
  if (/^[0-9a-fA-F]{64,}$/.test(raw) && raw.length % 2 === 0) {
    return Buffer.from(raw, "hex");
  }
  return Buffer.from(raw, "utf8");
}

function getLegacyKeyBytes(envName: string): Buffer {
  const raw = process.env[envName]?.trim() ?? "";
  if (raw.length < 32) {
    throw new Error(`${envName} must be set to a random 32-byte hex string`);
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  return crypto.createHash("sha256").update(raw).digest();
}

// RFC 5869 HKDF-SHA256 derives independent 32-byte subkeys per cryptographic purpose.
function deriveSubkey(envName: string, info: Buffer, length = 32): Buffer {
  const ikm = getMasterKeyBytes(envName);
  return Buffer.from(crypto.hkdfSync("sha256", ikm, HKDF_SALT, info, length));
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const digestA = crypto.createHash("sha256").update(a, "utf8").digest();
  const digestB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

// Keyed HMAC-SHA512 hash for privacy-safe identifiers (rate-limit buckets, log-free keys).
export function keyedHashSha512(value: string): string {
  try {
    const key = deriveSubkey("SESSION_SECRET", INFO_HASH_KEY, 64);
    return crypto.createHmac("sha512", key).update(value, "utf8").digest("base64url");
  } catch {
    return crypto.createHash("sha512").update(value, "utf8").digest("base64url");
  }
}

export function encryptToken(plaintext: string, aadContext?: string): string {
  const key = deriveSubkey("TOKEN_ENCRYPTION_KEY", INFO_TOKEN_ENC, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  if (aadContext) {
    cipher.setAAD(Buffer.from(aadContext, "utf8"));
  }
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2.${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptToken(
  payload: string,
  aadContext?: string
): { plaintext: string; needsReencrypt: boolean } {
  const parts = payload.split(".");
  if (parts.length === 4 && parts[0] === "v2") {
    const key = deriveSubkey("TOKEN_ENCRYPTION_KEY", INFO_TOKEN_ENC, 32);
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const ciphertext = Buffer.from(parts[3], "base64url");
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
      throw new Error("Invalid encrypted token parameters");
    }
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    if (aadContext) {
      decipher.setAAD(Buffer.from(aadContext, "utf8"));
    }
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    return { plaintext, needsReencrypt: false };
  }

  // Backward-compatible read for pre-v2 ciphertexts so existing accounts keep syncing,
  // then automatically re-encrypt to v2 (HKDF-SHA256 + AES-256-GCM + AAD).
  if (parts.length === 3) {
    const key = getLegacyKeyBytes("TOKEN_ENCRYPTION_KEY");
    const iv = Buffer.from(parts[0], "base64url");
    const tag = Buffer.from(parts[1], "base64url");
    const ciphertext = Buffer.from(parts[2], "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    return { plaintext, needsReencrypt: true };
  }

  throw new Error("Invalid encrypted token format");
}

export function encryptOAuthTransaction(plaintext: string): string {
  const key = deriveSubkey("SESSION_SECRET", INFO_OAUTH_TX_ENC, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(INFO_OAUTH_TX_ENC);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2.${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptOAuthTransaction(payload: string): string | null {
  try {
    const parts = payload.split(".");
    if (parts.length !== 4 || parts[0] !== "v2") {
      return null;
    }
    const key = deriveSubkey("SESSION_SECRET", INFO_OAUTH_TX_ENC, 32);
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const ciphertext = Buffer.from(parts[3], "base64url");
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
      return null;
    }
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(INFO_OAUTH_TX_ENC);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function signSessionValue(data: string): string {
  const secret = deriveSubkey("SESSION_SECRET", INFO_SESSION_MAC, 64);
  const payload = Buffer.from(data, "utf8").toString("base64url");
  const mac = crypto.createHmac("sha512", secret).update(`v2.${payload}`, "utf8").digest();
  return `v2.${payload}.${mac.toString("base64url")}`;
}

export function verifySessionValue(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v2") {
    return null;
  }
  const [, payload, mac] = parts;
  let secret: Buffer;
  try {
    secret = deriveSubkey("SESSION_SECRET", INFO_SESSION_MAC, 64);
  } catch {
    return null;
  }
  const expected = crypto.createHmac("sha512", secret).update(`v2.${payload}`, "utf8").digest();
  let macBuf: Buffer;
  try {
    macBuf = Buffer.from(mac, "base64url");
  } catch {
    return null;
  }
  if (macBuf.length !== expected.length || !crypto.timingSafeEqual(macBuf, expected)) {
    return null;
  }
  try {
    return Buffer.from(payload, "base64url").toString("utf8");
  } catch {
    return null;
  }
}

export function randomBase64Url(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function createPkceChallenge(verifier: string): string {
  return crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function buildTokenAad(userId: string, email: string): string {
  return `mailmind:v2:${userId}:${email.trim().toLowerCase()}`;
}
