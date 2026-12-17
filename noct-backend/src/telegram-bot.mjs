import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { botLoginCodePattern, publicOrigin } from './telegram-login.mjs';

const formerWebhookPath = '/api/v1/webhooks/telegram-bot';
const commands = [
  { command: 'start', description: 'Открыть магазин NOCT' },
  { command: 'account', description: 'Открыть личный кабинет' },
  { command: 'help', description: 'Помощь со входом' }
];

export function telegramBotConfig(env = process.env) {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;
  if (!/^[1-9][0-9]{0,19}:[A-Za-z0-9_-]{30,}$/.test(token)) {
    throw new Error('Set TELEGRAM_BOT_TOKEN from BotFather');
  }
  return { origin: publicOrigin(env.NOCT_PUBLIC_ORIGIN), token };
}

function commandReply(origin, update, accounts) {
  const message = update?.message;
  if (message?.chat?.type !== 'private' || !Number.isSafeInteger(message.chat.id) || message.chat.id <= 0 ||
      message.from?.id !== message.chat.id || message.from.is_bot || typeof message.text !== 'string') return null;
  const textInput = message.text.trim();
  const telegramId = String(message.from.id);
  const link = /^\/start(?:@[A-Za-z0-9_]+)?\s+login_([A-Za-z0-9_-]{43})$/.exec(textInput)?.[1];
  if (link && accounts) {
    const user = message.from;
    const name = [user.first_name, user.last_name].filter(value => typeof value === 'string').join(' ').trim().slice(0, 120);
    const username = typeof user.username === 'string' && /^[A-Za-z0-9_]{3,32}$/.test(user.username) ? user.username : null;
    const attached = accounts.bind(link, { telegramId, name, username });
    return { chat_id: message.chat.id, text: attached
      ? 'Отправь код, который видишь на странице входа NOCT. Вводи код только со страницы, которую открыл сам.'
      : 'Ссылка входа истекла или уже использована. Открой личный кабинет NOCT и начни вход заново.' };
  }
  const code = textInput.replace(/^\/login(?:@[A-Za-z0-9_]+)?\s+/i, '');
  if (accounts && botLoginCodePattern.test(code)) {
    const status = accounts.approve(telegramId, code);
    const text = {
      approved: 'Вход подтверждён. Вернись на открытую страницу NOCT.',
      mismatch: 'Код не подошёл. Сверь его с кодом на странице NOCT.',
      expired: 'Запрос входа уже закрыт или истёк. Если ты ещё не вошёл, начни вход заново на сайте NOCT.'
    }[status];
    return { chat_id: message.chat.id, text };
  }
  const command = /^\/(start|account|help)(?:@[A-Za-z0-9_]+)?(?:\s|$)/.exec(textInput)?.[1];
  if (!command) return null;
  const catalog = { text: 'Открыть каталог', url: origin + '/#gifts' };
  const account = { text: 'Личный кабинет', url: origin + '/?account=open' };
  const text = {
    start: 'NOCT — магазин коллекционных подарков Telegram за рубли. Открой каталог или войди в личный кабинет.',
    account: 'Открой личный кабинет и подтверди вход через Telegram на сайте NOCT.',
    help: 'Для входа открой личный кабинет на сайте NOCT и выбери «Войти через Telegram».'
  }[command];
  return {
    chat_id: message.chat.id, text,
    reply_markup: { inline_keyboard: command === 'start' ? [[catalog], [account]] : [[account]] }
  };
}

function botApi(token, fetcher, stopSignal) {
  return async (method, body = {}, timeoutMs = 10_000) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = stopSignal ? AbortSignal.any([stopSignal, timeout]) : timeout;
    let response;
    let payload;
    try {
      response = await fetcher('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      payload = await response.json();
    } catch {
      // Fetch errors can include the request URL, which contains the token.
      throw new Error('Telegram Bot API could not complete ' + method);
    }
    if (!response.ok || !payload?.ok) {
      const code = Number.isSafeInteger(payload?.error_code) ? payload.error_code : response.status;
      const retryAfter = payload?.parameters?.retry_after;
      throw Object.assign(new Error(`Telegram Bot API rejected ${method} (HTTP ${code})`), { code, retryAfter });
    }
    return payload.result;
  };
}

async function preparePolling(call, origin) {
  const webhook = await call('getWebhookInfo');
  if (!webhook?.url) return;
  const target = new URL(webhook.url);
  if (target.protocol !== 'https:' || target.hostname !== new URL(origin).hostname ||
      target.pathname !== formerWebhookPath) {
    throw Object.assign(new Error('The bot has a webhook registered for a different service'), { code: 409 });
  }
  await call('deleteWebhook', { drop_pending_updates: false });
}

export function createTelegramBot({ origin, token }, { fetcher = fetch, accounts } = {}) {
  const stop = new AbortController();
  const { signal } = stop;
  const call = botApi(token, fetcher, signal);
  let task;
  let usernameRequest;
  let preparation;

  function prepare() {
    preparation ??= preparePolling(call, origin).catch(error => {
      preparation = undefined;
      throw error;
    });
    return preparation;
  }

  async function poll() {
    let offset;
    let unsent;
    while (!signal.aborted) {
      try {
        await prepare();
        const updates = await call('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] }, 35_000);
        if (!Array.isArray(updates)) throw new Error('Telegram returned invalid bot updates');
        if (!updates.length) offset = undefined;
        for (const update of updates) {
          if (signal.aborted) return;
          if (!Number.isSafeInteger(update?.update_id) || update.update_id < (offset ?? 0)) continue;
          const reply = unsent?.id === update.update_id ? unsent.reply : commandReply(origin, update, accounts);
          if (reply) {
            unsent = { id: update.update_id, reply };
            try { await call('sendMessage', reply); }
            catch (error) {
              if (error.code !== 400 && error.code !== 403) throw error;
            }
            unsent = undefined;
          }
          offset = update.update_id + 1;
        }
      } catch (error) {
        if (signal.aborted) return;
        console.warn('Telegram bot:', error.message);
        if (error.code === 401) return;
        const delay = Number.isSafeInteger(error.retryAfter) ? Math.min(error.retryAfter, 86_400) * 1000 : 0;
        await sleep(Math.max(5000, delay), undefined, { signal, ref: false }).catch(() => {});
      }
    }
  }

  return {
    async username() {
      await prepare();
      usernameRequest ??= call('getMe').then(bot => {
        if (!bot?.is_bot || !/^[A-Za-z0-9_]{5,32}$/.test(bot.username ?? '')) {
          throw new Error('Telegram did not return a bot username');
        }
        return bot.username;
      }).catch(error => {
        usernameRequest = undefined;
        throw error;
      });
      return usernameRequest;
    },
    start() { task ??= poll(); },
    async stop() { stop.abort(); await task; }
  };
}

export async function registerTelegramBot({ token }, fetcher = fetch) {
  const call = botApi(token, fetcher);
  const bot = await call('getMe');
  await call('setMyCommands', { commands, scope: { type: 'all_private_chats' } });
  return bot.username;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const bot = telegramBotConfig();
    if (!bot) throw new Error('Set TELEGRAM_BOT_TOKEN from BotFather');
    const username = await registerTelegramBot(bot);
    console.log('Telegram command menu configured for @' + username);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
