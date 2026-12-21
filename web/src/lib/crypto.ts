import crypto from "crypto";

function getKeyBytes(envName: string): Buffer {
  const raw = process.env[envName]?.trim() ?? "";
  if (raw.length < 32) {
    throw new Error(`${envName} must be set to a random 32-byte hex string`);
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  return crypto.createHash("sha256").update(raw).digest();
}

export function encryptToken(plaintext: string): string {
  const key = getKeyBytes("TOKEN_ENCRYPTION_KEY");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptToken(payload: string): string {
  const parts = payload.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted token format");
  }
  const key = getKeyBytes("TOKEN_ENCRYPTION_KEY");
  const iv = Buffer.from(parts[0], "base64url");
  const tag = Buffer.from(parts[1], "base64url");
  const ciphertext = Buffer.from(parts[2], "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export function signValue(data: string): string {
  const secret = getKeyBytes("SESSION_SECRET");
  const payload = Buffer.from(data, "utf8").toString("base64url");
  const mac = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${mac}`;
}

export function verifySignedValue(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const [payload, mac] = parts;
  let secret: Buffer;
  try {
    secret = getKeyBytes("SESSION_SECRET");
  } catch {
    return null;
  }
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  const macBuf = Buffer.from(mac);
  const expectedBuf = Buffer.from(expected);
  if (macBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(macBuf, expectedBuf)) {
    return null;
  }
  try {
    return Buffer.from(payload, "base64url").toString("utf8");
  } catch {
    return null;
  }
}

export function randomStateToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}
