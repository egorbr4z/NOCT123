import { timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { publicOrigin, telegramLoginConfig } from './telegram-login.mjs';

export const botWebhookPath = '/api/v1/webhooks/telegram-bot';
const commands = [
  { command: 'start', description: 'Открыть магазин NOCT' },
  { command: 'account', description: 'Открыть личный кабинет' },
  { command: 'help', description: 'Помощь со входом' }
];

export function telegramBotConfig(env = process.env) {
  const secret = env.TELEGRAM_BOT_WEBHOOK_SECRET;
  if (!secret) return null;
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(secret)) {
    throw new Error('Set TELEGRAM_BOT_WEBHOOK_SECRET to a random URL-safe string of at least 32 characters');
  }
  const origin = publicOrigin(env.NOCT_PUBLIC_ORIGIN);
  const port = new URL(origin).port;
  if (port && !['80', '88', '8443'].includes(port)) throw new Error('Use a public HTTPS port supported by Telegram webhooks');
  return { origin, secret };
}

export function createTelegramBot({ origin, secret }) {
  const expected = Buffer.from(secret);
  return {
    accepts(header) {
      if (typeof header !== 'string') return false;
      const offered = Buffer.from(header);
      return offered.length === expected.length && timingSafeEqual(offered, expected);
    },
    reply(update) {
      const message = update?.message;
      if (message?.chat?.type !== 'private' || !Number.isSafeInteger(message.chat.id) || message.chat.id <= 0 ||
          message.from?.is_bot || typeof message.text !== 'string') return null;
      const command = /^\/(start|account|help)(?:@[A-Za-z0-9_]+)?(?:\s|$)/.exec(message.text)?.[1];
      if (!command) return null;
      const catalog = { text: 'Открыть каталог', url: origin + '/#gifts' };
      const account = { text: 'Личный кабинет', url: origin + '/?account=open' };
      const text = {
        start: 'NOCT — магазин коллекционных подарков Telegram за рубли. Открой каталог или войди в личный кабинет.',
        account: 'Открой личный кабинет и подтверди вход через Telegram на сайте NOCT.',
        help: 'Для входа открой личный кабинет на сайте NOCT и выбери «Войти через Telegram».'
      }[command];
      return {
        method: 'sendMessage', chat_id: message.chat.id, text,
        reply_markup: { inline_keyboard: command === 'start' ? [[catalog], [account]] : [[account]] }
      };
    }
  };
}

export async function registerTelegramBot({ token, clientId, origin, secret }, fetcher = fetch) {
  if (!/^[1-9][0-9]{0,19}:[A-Za-z0-9_-]{30,}$/.test(token ?? '')) {
    throw new Error('Set TELEGRAM_BOT_TOKEN from BotFather');
  }
  async function call(method, body) {
    try {
      const response = await fetcher('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {})
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (!result.ok) throw new Error();
      return result.result;
    } catch {
      // The request URL contains the bot token.
      throw new Error('Telegram Bot API rejected or did not complete ' + method);
    }
  }
  const bot = await call('getMe');
  if (!bot?.is_bot || String(bot.id) !== clientId) {
    throw new Error('The Bot API token and Telegram Login client ID must belong to the same bot');
  }
  await call('setMyCommands', { commands, scope: { type: 'all_private_chats' } });
  const url = origin + botWebhookPath;
  await call('setWebhook', { url, secret_token: secret, allowed_updates: ['message'] });
  const info = await call('getWebhookInfo');
  if (info?.url !== url) throw new Error('Telegram did not confirm the configured webhook URL');
  return bot.username;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const login = telegramLoginConfig();
    const webhook = telegramBotConfig();
    if (!login || !webhook) throw new Error('Set Telegram Login and bot webhook credentials in .env');
    const username = await registerTelegramBot({ ...webhook, clientId: login.clientId, token: process.env.TELEGRAM_BOT_TOKEN });
    console.log('Telegram webhook and commands configured for @' + username);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
