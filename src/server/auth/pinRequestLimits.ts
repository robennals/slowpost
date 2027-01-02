import { ApiError } from '../api/types';
import type { DbAdapter } from '../db/types';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const MAX_PIN_REQUESTS_PER_EMAIL_PER_HOUR = 5;
export const MAX_PIN_REQUESTS_PER_EMAIL_PER_DAY = 10;
export const MAX_PIN_REQUESTS_PER_IP_PER_HOUR = 20;
export const MAX_PIN_REQUESTS_FROM_STRANGERS_PER_DAY = 50;

/** True if this address has no account and nobody has added it as a subscriber. */
async function isStranger(db: DbAdapter, email: string): Promise<boolean> {
  if (await db.getDocument('users', email)) return false;
  const pendingSubscriptions = await db.getParentLinks('subscriptions', `pending-${email}`);
  return pendingSubscriptions.length === 0;
}

/**
 * Counts a request to email a PIN, and throws a 429 if there have been too many.
 * This stops the login form from being used to flood people with email.
 */
export async function enforcePinRequestLimits(
  db: DbAdapter,
  email: string,
  ipAddress: string | undefined
): Promise<void> {
  const enforce = async (key: string, max: number, windowMs: number) => {
    const count = await db.incrementCounter(`pin-request:${key}`, new Date(Date.now() + windowMs));
    if (count > max) {
      console.warn(`[enforcePinRequestLimits] Limit of ${max} reached for ${key}`);
      throw new ApiError(429, 'Too many PIN requests. Please try again later.');
    }
  };

  const emailKey = email.toLowerCase();
  if (ipAddress) {
    await enforce(`ip-hour:${ipAddress}`, MAX_PIN_REQUESTS_PER_IP_PER_HOUR, HOUR_MS);
  }
  await enforce(`email-hour:${emailKey}`, MAX_PIN_REQUESTS_PER_EMAIL_PER_HOUR, HOUR_MS);
  await enforce(`email-day:${emailKey}`, MAX_PIN_REQUESTS_PER_EMAIL_PER_DAY, DAY_MS);
  if (await isStranger(db, email)) {
    await enforce('strangers-day', MAX_PIN_REQUESTS_FROM_STRANGERS_PER_DAY, DAY_MS);
  }
}
