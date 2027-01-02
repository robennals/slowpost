import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { checkBotId } from 'botid/server';
import { POST } from '../../../src/app/api/auth/request-pin/route';
import {
  MAX_PIN_REQUESTS_FROM_STRANGERS_PER_DAY,
  MAX_PIN_REQUESTS_PER_EMAIL_PER_DAY,
  MAX_PIN_REQUESTS_PER_EMAIL_PER_HOUR,
  MAX_PIN_REQUESTS_PER_IP_PER_HOUR,
} from '../../../src/server/auth/pinRequestLimits';
import { BOT_PROTECTED_ROUTES } from '../../../src/shared/botProtectedRoutes';
import { createTestDeps, createUserWithProfile, type TestDeps } from '../helpers/handlerTestUtils';

vi.mock('botid/server', () => ({ checkBotId: vi.fn() }));

const HOUR_MS = 60 * 60 * 1000;

function botCheckResult(isBot: boolean): Awaited<ReturnType<typeof checkBotId>> {
  return {
    isBot,
    isHuman: !isBot,
    isVerifiedBot: false,
    bypassed: false,
    verifiedBotName: undefined,
    verifiedBotCategory: undefined,
    classificationReason: undefined,
    classificationCategory: undefined,
  };
}

describe('POST /api/auth/request-pin abuse protection', () => {
  let deps: TestDeps;
  const sendPinEmail = vi.fn();

  function requestPin(email: unknown, ip = '203.0.113.1') {
    const request = new NextRequest('https://slowpost.org/api/auth/request-pin', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: 'slowpost.org', 'x-forwarded-for': ip },
      body: JSON.stringify({ email }),
    });
    return POST(request, { params: {} });
  }

  async function statusesFor(count: number, request: (index: number) => Promise<Response>) {
    const statuses: number[] = [];
    for (let index = 0; index < count; index++) {
      statuses.push((await request(index)).status);
    }
    return statuses;
  }

  const allowed = (count: number) => Array<number>(count).fill(200);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubEnv('SKIP_PIN', 'false');
    vi.mocked(checkBotId).mockResolvedValue(botCheckResult(false));
    sendPinEmail.mockReset().mockResolvedValue(undefined);
    deps = createTestDeps({
      skipPin: false,
      mailer: {
        sendPinEmail,
        sendNewSubscriberNotification: vi.fn(),
        sendGroupJoinRequestNotification: vi.fn(),
        sendAnnualLetterReminder: vi.fn(),
        sendAnnualLetterFollowUp: vi.fn(),
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('is listed as a route the browser prepares a bot check for', () => {
    expect(BOT_PROTECTED_ROUTES).toContainEqual({ path: '/api/auth/request-pin', method: 'POST' });
  });

  it('sends no email to a bot', async () => {
    vi.mocked(checkBotId).mockResolvedValue(botCheckResult(true));
    expect((await requestPin('victim@example.com')).status).toBe(403);
    expect(sendPinEmail).not.toHaveBeenCalled();
  });

  it('still lets people log in if the bot check is unavailable', async () => {
    vi.mocked(checkBotId).mockRejectedValue(new Error('unavailable'));
    expect((await requestPin('person@example.com')).status).toBe(200);
  });

  it.each([['a@example.com,b@example.com'], ['Name <a@example.com>'], ['nonsense'], [['a@example.com']]])(
    'rejects %j, which is not a single address',
    async (email) => {
      expect((await requestPin(email)).status).toBe(400);
      expect(sendPinEmail).not.toHaveBeenCalled();
    }
  );

  it('limits emails to one address per hour, whatever the IP or capitalisation', async () => {
    const max = MAX_PIN_REQUESTS_PER_EMAIL_PER_HOUR;
    const statuses = await statusesFor(max + 1, (index) =>
      requestPin(index % 2 ? 'victim@example.com' : 'Victim@example.com', `203.0.113.${index}`)
    );
    expect(statuses).toEqual([...allowed(max), 429]);
    expect(sendPinEmail).toHaveBeenCalledTimes(max);

    vi.setSystemTime(Date.now() + HOUR_MS);
    expect((await requestPin('victim@example.com')).status).toBe(200);
  });

  it('limits emails to one address per day', async () => {
    const max = MAX_PIN_REQUESTS_PER_EMAIL_PER_DAY;
    const statuses = await statusesFor(max + 1, (index) => {
      vi.setSystemTime(Date.now() + HOUR_MS);
      return requestPin('victim@example.com', `203.0.113.${index}`);
    });
    expect(statuses).toEqual([...allowed(max), 429]);
  });

  it('limits requests from one IP address', async () => {
    const max = MAX_PIN_REQUESTS_PER_IP_PER_HOUR;
    const statuses = await statusesFor(max + 1, (index) => requestPin(`victim${index}@example.com`));
    expect(statuses).toEqual([...allowed(max), 429]);
  });

  it('limits emails to strangers, but not to members or people added as subscribers', async () => {
    const max = MAX_PIN_REQUESTS_FROM_STRANGERS_PER_DAY;
    const statuses = await statusesFor(max + 1, (index) =>
      requestPin(`stranger${index}@example.com`, `203.0.113.${index}`)
    );
    expect(statuses).toEqual([...allowed(max), 429]);

    await createUserWithProfile(deps, 'member@example.com', 'member', 'Member');
    await deps.db.addLink('subscriptions', 'member', 'pending-friend@example.com', {});
    expect((await requestPin('member@example.com')).status).toBe(200);
    expect((await requestPin('friend@example.com')).status).toBe(200);
  });

  it('never puts the PIN in a production response, even if the headers claim to be local', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const response = await requestPin('victim@example.com', '127.0.0.1');
    expect(await response.json()).not.toHaveProperty('pin');
    expect(sendPinEmail).toHaveBeenCalledOnce();
  });
});
