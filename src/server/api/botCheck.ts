import { checkBotId } from 'botid/server';
import { ApiError } from './types';

/**
 * Rejects the current request if Vercel BotID says it comes from a bot.
 * Every route that calls this must also be listed in `BOT_PROTECTED_ROUTES`,
 * or BotID will treat real users as bots.
 */
export async function rejectBots(): Promise<void> {
  let isBot: boolean;
  try {
    ({ isBot } = await checkBotId());
  } catch (error) {
    // Let the request through: a BotID outage should not stop everyone from
    // logging in, and the PIN request limits still apply.
    console.error('[rejectBots] BotID check failed', error);
    return;
  }

  if (isBot) {
    throw new ApiError(
      403,
      "We couldn't confirm that you're not a bot. Please reload the page and try again, or try another browser."
    );
  }
}
