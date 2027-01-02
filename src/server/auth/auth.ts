import crypto from 'crypto';
import type { DbAdapter } from '../db/types';

export interface AuthData {
  email: string;
  pin: string;
  pinExpiresAt: string;
  sessions: AuthSession[];
}

export interface AuthSession {
  username: string;
  fullName: string;
  token: string;
  expiresAt: string;
}

export interface UserProfile {
  username: string;
  email: string;
  fullName: string;
}

const PIN_EXPIRY_MS = 15 * 60 * 1000; // 15 minutes
export const MAX_WRONG_PIN_GUESSES = 5;
const SESSION_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export class AuthService {
  constructor(
    private db: DbAdapter,
    private skipPin: boolean = false
  ) {}

  private generatePin(): string {
    return crypto.randomInt(100000, 1000000).toString();
  }

  private generateToken(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  async requestPin(email: string): Promise<{ pin: string; requiresSignup: boolean }> {
    const pin = this.generatePin();
    const pinExpiresAt = new Date(Date.now() + PIN_EXPIRY_MS).toISOString();

    // Check if user exists
    const user = await this.db.getDocument<UserProfile>('users', email);
    const requiresSignup = !user;

    // Store or update auth data
    const existingAuth = await this.db.getDocument<AuthData>('auth', email);

    if (existingAuth) {
      await this.db.updateDocument<AuthData>('auth', email, {
        pin,
        pinExpiresAt,
      });
    } else {
      await this.db.addDocument<AuthData>('auth', email, {
        email,
        pin,
        pinExpiresAt,
        sessions: [],
      });
    }

    return { pin, requiresSignup };
  }

  async verifyPin(email: string, pin: string): Promise<boolean> {
    if (this.skipPin && pin === 'skip') {
      return true;
    }

    const authData = await this.db.getDocument<AuthData>('auth', email);
    if (!authData?.pin) return false;

    const now = new Date();
    const expiresAt = new Date(authData.pinExpiresAt);
    if (now >= expiresAt) return false;

    // Count the guess before checking it, so that guesses sent at the same time
    // can't all get in under the limit.
    const guessCounter = `pin-guess:${email}:${authData.pinExpiresAt}`;
    const guesses = await this.db.incrementCounter(guessCounter, expiresAt);
    if (guesses > MAX_WRONG_PIN_GUESSES || authData.pin !== pin) return false;

    // Only wrong guesses count. Signup re-sends a correct PIN if the username was taken.
    await this.db.resetCounter(guessCounter);
    return true;
  }

  async createSession(email: string): Promise<AuthSession> {
    const user = await this.db.getDocument<UserProfile>('users', email);
    if (!user) {
      throw new Error('User not found');
    }

    const token = this.generateToken();
    const expiresAt = new Date(Date.now() + SESSION_EXPIRY_MS).toISOString();

    const session: AuthSession = {
      username: user.username,
      fullName: user.fullName,
      token,
      expiresAt,
    };

    // Store session in a separate collection for easy lookup
    await this.db.addDocument('sessions', token, session);

    // Also add to auth data for reference
    const authData = await this.db.getDocument<AuthData>('auth', email);
    if (authData) {
      await this.db.updateDocument<AuthData>('auth', email, {
        sessions: [...(authData.sessions || []), session],
      });
    }

    return session;
  }

  async verifySession(token: string): Promise<AuthSession | null> {
    const session = await this.db.getDocument<AuthSession>('sessions', token);
    if (!session) return null;

    const now = new Date();
    const expiresAt = new Date(session.expiresAt);

    if (now >= expiresAt) return null;

    return session;
  }

  async createUser(email: string, username: string, fullName: string, planToSend?: boolean): Promise<UserProfile> {
    // Check if email is already registered
    const existingUser = await this.db.getDocument<UserProfile>('users', email);
    if (existingUser) {
      throw new Error('User already exists');
    }

    // Check if username is already taken
    const existingProfile = await this.db.getDocument('profiles', username);
    if (existingProfile) {
      throw new Error('Username already taken');
    }

    // Check if this email was previously added manually (has auth record but no user record)
    const existingAuth = await this.db.getDocument<any>('auth', email);
    const pendingIdentifier = `pending-${email}`;

    const user: UserProfile = {
      email,
      username,
      fullName,
    };

    await this.db.addDocument<UserProfile>('users', email, user);

    // Create the profile with chosen username
    await this.db.addDocument('profiles', username, {
      username,
      fullName,
      bio: '',
      email,
      planToSend: planToSend !== undefined ? planToSend : true,
    });

    // If this email was previously added manually, migrate the pending subscriptions
    if (existingAuth && !existingAuth.hasAccount) {
      // Get all subscriptions where the pending identifier is the subscriber
      const subscriptions = await this.db.getParentLinks<any>('subscriptions', pendingIdentifier);

      // For each subscription, update it to use the new real username
      for (const subscription of subscriptions) {
        const subscribedToUsername = subscription.subscribedToUsername;
        if (subscribedToUsername) {
          // Delete the old pending link and create a new one with the real username
          await this.db.deleteLink('subscriptions', subscribedToUsername, pendingIdentifier);
          await this.db.addLink('subscriptions', subscribedToUsername, username, {
            ...subscription,
            subscriberUsername: username,
            // Remove pending fields since they now have a real account
            pendingEmail: undefined,
            pendingFullName: undefined,
          });
        }
      }
    }

    // Update or create auth record to mark that the account is now fully created
    if (existingAuth) {
      await this.db.updateDocument('auth', email, {
        hasAccount: true,
      });
    }

    return user;
  }
}
