import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';

export interface TelegramUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface AuthenticatedRequest extends FastifyRequest {
  telegramUser: TelegramUser;
}

export function verifyTelegramInitData(
  initData: string,
  botToken: string,
  maxAgeSeconds = 86_400,
): TelegramUser {
  const params = new URLSearchParams(initData);
  const receivedHash = params.get('hash');
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) {
    throw new Error('Invalid Telegram initData hash.');
  }

  const authDate = Number(params.get('auth_date'));
  if (!Number.isInteger(authDate) || authDate <= 0) {
    throw new Error('Missing or invalid Telegram auth_date.');
  }
  const now = Math.floor(Date.now() / 1000);
  if (authDate > now + 60 || now - authDate > maxAgeSeconds) {
    throw new Error('Telegram initData has expired.');
  }

  const dataCheckString = [...params.entries()]
    .filter(([key]) => key !== 'hash')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

  const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const calculatedHash = createHmac('sha256', secretKey).update(dataCheckString).digest();
  const suppliedHash = Buffer.from(receivedHash, 'hex');
  if (suppliedHash.length !== calculatedHash.length || !timingSafeEqual(suppliedHash, calculatedHash)) {
    throw new Error('Telegram initData signature verification failed.');
  }

  const rawUser = params.get('user');
  if (!rawUser) throw new Error('Telegram user is missing from initData.');
  const user: unknown = JSON.parse(rawUser);
  if (
    typeof user !== 'object' || user === null ||
    !('id' in user) || typeof user.id !== 'number' || !Number.isSafeInteger(user.id) ||
    !('first_name' in user) || typeof user.first_name !== 'string'
  ) {
    throw new Error('Invalid Telegram user payload.');
  }
  return user as TelegramUser;
}
