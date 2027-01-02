import { describe, it, expect, beforeEach } from 'vitest';
import { AuthService, MAX_WRONG_PIN_GUESSES } from '../../../src/server/auth/auth';
import { MockDbAdapter } from '../helpers/mockDbAdapter';

describe('AuthService', () => {
  let db: MockDbAdapter;
  let service: AuthService;

  beforeEach(() => {
    db = new MockDbAdapter();
    service = new AuthService(db);
  });

  it('issues a PIN for new users and marks signup required', async () => {
    const email = 'new-user@example.com';

    const { pin, requiresSignup } = await service.requestPin(email);

    expect(pin).toHaveLength(6);
    expect(requiresSignup).toBe(true);

    const authRecord = await db.getDocument<any>('auth', email);
    expect(authRecord).not.toBeNull();
    expect(authRecord?.pin).toBe(pin);
  });

  it('retains existing users when requesting a PIN', async () => {
    const email = 'existing@example.com';
    await db.addDocument('users', email, {
      email,
      username: 'existing',
      fullName: 'Existing User',
    });

    const { requiresSignup } = await service.requestPin(email);

    expect(requiresSignup).toBe(false);
  });

  it('verifies valid and expired PINs correctly', async () => {
    const email = 'verify@example.com';
    const { pin } = await service.requestPin(email);

    await expect(service.verifyPin(email, pin)).resolves.toBe(true);

    await db.updateDocument('auth', email, {
      pinExpiresAt: new Date(Date.now() - 1_000).toISOString(),
    });

    await expect(service.verifyPin(email, pin)).resolves.toBe(false);
  });

  describe('wrong PIN guesses', () => {
    const email = 'target@example.com';
    const wrongPin = '000000'; // Real PINs start at 100000

    it('cancels a PIN after too many, until a new one is requested', async () => {
      const { pin } = await service.requestPin(email);
      for (let guess = 0; guess < MAX_WRONG_PIN_GUESSES; guess++) {
        expect(await service.verifyPin(email, wrongPin)).toBe(false);
      }
      expect(await service.verifyPin(email, pin)).toBe(false);

      await new Promise((resolve) => setTimeout(resolve, 5)); // The new PIN needs a later expiry
      const { pin: newPin } = await service.requestPin(email);
      expect(await service.verifyPin(email, newPin)).toBe(true);
    });

    it('accepts the right PIN on the last allowed guess', async () => {
      const { pin } = await service.requestPin(email);
      for (let guess = 1; guess < MAX_WRONG_PIN_GUESSES; guess++) {
        await service.verifyPin(email, wrongPin);
      }
      expect(await service.verifyPin(email, pin)).toBe(true);
    });

    it('does not count correct guesses', async () => {
      const { pin } = await service.requestPin(email);
      for (let guess = 0; guess <= MAX_WRONG_PIN_GUESSES; guess++) {
        expect(await service.verifyPin(email, pin)).toBe(true);
      }
    });
  });

  it('allows skipping PIN validation when configured', async () => {
    const skipService = new AuthService(db, true);

    await expect(skipService.verifyPin('any@example.com', 'skip')).resolves.toBe(true);
  });

  it('creates user profiles and prevents duplicates', async () => {
    const email = 'profile@example.com';

    const user = await service.createUser(email, 'profile-user', 'Profile User');

    expect(user).toMatchObject({
      email,
      username: 'profile-user',
      fullName: 'Profile User',
    });

    const profile = await db.getDocument<any>('profiles', 'profile-user');
    expect(profile).toMatchObject({
      username: 'profile-user',
      fullName: 'Profile User',
    });

    await expect(service.createUser(email, 'profile-user', 'Duplicate')).rejects.toThrow('User already exists');
  });

  it('creates and verifies sessions with expiry enforcement', async () => {
    const email = 'session@example.com';
    await service.createUser(email, 'session-user', 'Session User');
    await service.requestPin(email);

    const session = await service.createSession(email);

    expect(session.token).toBeDefined();
    expect(session.username).toBe('session-user');

    const storedSession = await db.getDocument<any>('sessions', session.token);
    expect(storedSession).not.toBeNull();

    const authRecord = await db.getDocument<any>('auth', email);
    expect(authRecord?.sessions).toHaveLength(1);

    const verified = await service.verifySession(session.token);
    expect(verified).not.toBeNull();

    await db.updateDocument('sessions', session.token, {
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
    });

    const expired = await service.verifySession(session.token);
    expect(expired).toBeNull();
  });
});
