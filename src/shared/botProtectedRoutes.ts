/** Routes where the browser must prove to Vercel BotID that it is not a bot. */
export const BOT_PROTECTED_ROUTES = [{ path: '/api/auth/request-pin', method: 'POST' }];
