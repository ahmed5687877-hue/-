import {
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
  createHash,
  createHmac,
  createCipheriv,
  createDecipheriv,
} from 'node:crypto';
import { promisify } from 'node:util';
import * as OTPAuth from 'otpauth';
const scrypt = promisify(scryptCallback);
export const token = () => randomBytes(32).toString('hex');
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const opaque = (value: string, key: string) =>
  createHmac('sha256', Buffer.from(key, 'hex')).update(value).digest('hex');
export function equal(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  const key = (await (scrypt as any)(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  })) as Buffer;
  return `scrypt$${salt}$${key.toString('hex')}`;
}
export async function verifyPassword(password: string, encoded: string) {
  const [, salt, key] = encoded.split('$');
  if (!salt || !key) return false;
  const candidate = (await (scrypt as any)(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  })) as Buffer;
  return equal(candidate.toString('hex'), key);
}
export function encrypt(text: string, key: string) {
  const iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  const content = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv.toString('hex'), c.getAuthTag().toString('hex'), content.toString('hex')].join('.');
}
export function decrypt(text: string, key: string) {
  const [iv, tag, data] = text.split('.');
  const c = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), Buffer.from(iv, 'hex'));
  c.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([c.update(Buffer.from(data, 'hex')), c.final()]).toString('utf8');
}
export function totp(secret?: string, email = 'Masar') {
  return new OTPAuth.TOTP({
    issuer: 'Masar',
    label: email,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: secret ? OTPAuth.Secret.fromBase32(secret) : new OTPAuth.Secret({ size: 20 }),
  });
}
export function verifyTotp(secret: string, code: string) {
  if (!/^\d{6}$/.test(code)) return null;
  const now = Date.now(),
    delta = totp(secret).validate({ token: code, timestamp: now, window: 1 });
  return delta === null ? null : Math.floor(now / 30000) + delta;
}
export function normalize(text: string) {
  return text
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0640]/g, '');
}
export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    public message: string,
  ) {
    super(message);
  }
}
