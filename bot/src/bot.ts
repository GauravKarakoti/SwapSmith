import { Telegraf, Context, Markup } from 'telegraf';
import { message } from 'telegraf/filters';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';

import logger, { Sentry, handleError } from './services/logger';
import { getOrderStatus } from './services/sideshift-client';
import { getTopYieldPools, YieldPool } from './services/yield-client';
import * as db from './services/database';
import { OrderMonitor } from './services/order-monitor';
import { parseUserCommand } from './services/parseUserCommand';
import { reputationService } from './services/reputation-service';
import { TERMINAL_STATUSES_LIST } from './constants';
import { limitOrderWorker } from './workers/limitOrderWorker';
import { DCAScheduler } from './services/dca-scheduler';
import { ErrorDetails } from './types/Logger';
import { resolveAddress } from './services/address-resolver';
import { isValidAddress } from '../../shared/dist/services/address-validator';
import { registerProcessHandlers, shutdownManager } from './services/shutdown-manager';
import { createBotRateLimitMiddleware, getRateLimitConfigFromEnv } from './utils/rate-limit-middleware';

dotenv.config();

const formatYieldPools = (pools: YieldPool[]) =>
  pools.length === 0
    ? 'Live rates are unavailable right now. Please try again later.'
    : pools.map((p) => `• ${p.project} (${p.chain}): ${p.apy.toFixed(2)}% APR`).join('\n');

const BOT_TOKEN = process.env['BOT_TOKEN'] ?? '';
if (!BOT_TOKEN) {
  throw new Error('BOT_TOKEN environment variable is required');
}

const MINI_APP_URL = process.env['MINI_APP_URL'] || 'https://swapsmithminiapp.netlify.app/';
const PORT = Number.parseInt(process.env['PORT'] || '3000', 10) || 3000;
const SIDESHIFT_IP = process.env['SIDESHIFT_CLIENT_IP'] || '127.0.0.1';

const TERMINAL_SET = new Set(TERMINAL_STATUSES_LIST);
const bot = new Telegraf(BOT_TOKEN);
const dcaScheduler = new DCAScheduler();

const orderMonitor = new OrderMonitor({
  getOrderStatus: (orderId) => getOrderStatus(orderId, SIDESHIFT_IP),
  updateOrderStatus: db.updateOrderStatus,
  updateWatchedOrderStatus: db.updateWatchedOrderStatus,
  getPendingOrders: db.getPendingOrders,
  getPendingWatchedOrders: db.getPendingWatchedOrders,
  addWatchedOrder: db.addWatchedOrder,
  onStatusChange: async (telegramId, orderId, oldStatus, newStatus) => {
    try {
      await bot.telegram.sendMessage(
        telegramId,
        `🔔 *Order Status Update*\n\nOrder \`${orderId}\` status changed to: *${newStatus.toUpperCase()}*`,
        { parse_mode: 'Markdown' }
      );

      const wasTerminal = TERMINAL_SET.has(oldStatus);
      const isTerminal = TERMINAL_SET.has(newStatus);
      const botAddress = reputationService.getBotAddress();

      if (botAddress && isTerminal && !wasTerminal) {
        await reputationService.recordSwapOutcome(botAddress, newStatus === 'settled');
      }
    } catch (error) {
      logger.error(`[Bot] Failed to send status update to ${telegramId}:`, error);
    }
  },
});

bot.use(createBotRateLimitMiddleware(getRateLimitConfigFromEnv()));

const app = express();
const allowedOrigins = [MINI_APP_URL, 'http://localhost:3000', 'http://localhost:3001'];

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error('CORS policy rejected origin'));
    },
  })
);
app.use(express.json());

const FREQUENCY_TO_HOURS: Record<string, number> = {
  daily: 24,
  weekly: 24 * 7,
  'bi-weekly': 24 * 14,
  monthly: 24 * 30,
  quarterly: 24 * 90,
};

bot.start((ctx: Context) =>
  ctx.reply('🤖 *Welcome to SwapSmith!*\n\nVoice-enabled crypto trading assistant.', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([Markup.button.url('🌐 Open Web App', MINI_APP_URL)]),
  })
);

bot.command('yield', async (ctx: Context) => {
  await ctx.reply('📈 Fetching top yield opportunities...');
  try {
    const yields = await getTopYieldPools();
    await ctx.replyWithMarkdown(`📈 *Top Stablecoin Yields:*\n\n${formatYieldPools(yields)}`);
  } catch {
    await ctx.reply('❌ Failed to fetch yields.');
  }
});

bot.command('clear', async (ctx: Context) => {
  if (!ctx.from) return;
  await db.clearConversationState(ctx.from.id);
  await ctx.reply('🗑️ Conversation cleared');
});

bot.command('reputation', async (ctx: Context) => {
  const botAddress = reputationService.getBotAddress();
  if (!botAddress) {
    return ctx.reply('⚠️ Reputation tracking is not configured for this agent.');
  }
  const reputation = await reputationService.getReputation(botAddress);
  if (!reputation) {
    return ctx.reply('⚠️ Could not fetch reputation stats.');
  }
  return ctx.reply(
    `🛡️ *Agent Reputation*\n\nTrust Score: *${reputation.score}%*\nSuccess Rate: ${reputation.success}/${reputation.total} swaps`,
    { parse_mode: 'Markdown' }
  );
});

bot.on(message('text'), async (ctx) => {
  if (ctx.message.text.startsWith('/')) return;

  const userId = ctx.from.id;
  const userInput = ctx.message.text;
  const state = await db.getConversationState(userId);

  if (
    state?.parsedCommand &&
    !state.parsedCommand.settleAddress &&
    ['swap', 'checkout', 'portfolio', 'limit_order', 'stake', 'swap_and_stake'].includes(
      state.parsedCommand.intent
    )
  ) {
    const resolved = await resolveAddress(userId, userInput.trim());
    const targetChain =
      state.parsedCommand.toChain ||
      state.parsedCommand.toNetwork ||
      state.parsedCommand.fromChain ||
      'ethereum';

    if (resolved.address && isValidAddress(resolved.address, targetChain)) {
      const updated = { ...state.parsedCommand, settleAddress: resolved.address };
      await db.setConversationState(userId, { parsedCommand: updated, step: 'confirm' });

      return ctx.reply(
        `✅ Address resolved:\n\`${resolved.originalInput}\` → \`${resolved.address}\``,
        {
          parse_mode: 'Markdown',
          ...Markup.inlineKeyboard([
            Markup.button.callback('✅ Confirm', `confirm_${updated.intent}`),
            Markup.button.callback('❌ Cancel', 'cancel_swap'),
          ]),
        }
      );
    }
  }

  const parsed = await parseUserCommand(userInput, []);
  if (!parsed.success) {
    return ctx.replyWithMarkdown(parsed.validationErrors?.join('\n') || '❌ I didn’t understand.');
  }

  if (parsed.intent === 'yield_scout') {
    const yields = await getTopYieldPools();
    return ctx.replyWithMarkdown(`📈 *Top Stablecoin Yields:*\n\n${formatYieldPools(yields)}`);
  }

  if (parsed.intent === 'stake') {
    await db.setConversationState(userId, { parsedCommand: parsed, step: 'confirm' });
    const { fromAsset, amount, fromChain, toProject } = parsed;
    const { getStakingProvider, isStakingSupported } = await import('./services/yield-client');

    if (!fromAsset || !isStakingSupported(fromAsset)) {
      return ctx.replyWithMarkdown(
        `❌ *Staking not supported for ${fromAsset || 'asset'}*\n\nSupported tokens: ETH, MATIC, SOL, ATOM, USDC`
      );
    }

    const provider = getStakingProvider(fromAsset, toProject || undefined);
    if (!provider) {
      return ctx.replyWithMarkdown(`❌ *No staking provider found for ${fromAsset}*`);
    }

    const msg =
      `🥩 *Stake ${fromAsset}*\n\n` +
      `Amount: ${amount ? `${amount} ${fromAsset}` : `All ${fromAsset}`}\n` +
      `Chain: ${fromChain || provider.chain}\n` +
      `Provider: ${provider.provider}\n` +
      `Receive: ${provider.stakingToken}\n` +
      `Est. APR: ${provider.apr}%\n\n` +
      `Proceed with staking?`;

    return ctx.replyWithMarkdown(
      msg,
      Markup.inlineKeyboard([
        Markup.button.callback('✅ Yes', 'confirm_stake'),
        Markup.button.callback('❌ Cancel', 'cancel_swap'),
      ])
    );
  }

  if (parsed.intent === 'portfolio') {
    await db.setConversationState(userId, { parsedCommand: parsed, step: 'confirm' });
    const msg =
      `📊 *Portfolio Strategy*\n\n` +
      (parsed.portfolio?.map((p: any) => `• ${p.percentage}% → ${p.toAsset} on ${p.toChain || p.network}`).join('\n') || '');

    return ctx.replyWithMarkdown(
      msg || 'No allocations found.',
      Markup.inlineKeyboard([
        Markup.button.webApp('📱 Batch Sign', MINI_APP_URL),
        Markup.button.callback('❌ Cancel', 'cancel_swap'),
      ])
    );
  }

  await db.setConversationState(userId, { parsedCommand: parsed, step: 'confirm' });

  if (parsed.intent === 'dca') {
    return ctx.replyWithMarkdown(
      `📅 *Confirm DCA Plan*\n\nAmount: $${parsed.amount}\nFrom: ${parsed.fromAsset || 'USDC'}\nTo: ${parsed.toAsset}\nFrequency: ${parsed.frequency}\n\nReady to schedule?`,
      Markup.inlineKeyboard([
        Markup.button.callback('✅ Confirm DCA', 'confirm_dca'),
        Markup.button.callback('❌ Cancel', 'cancel_action'),
      ])
    );
  }

  if (parsed.intent === 'limit_order') {
    const cond = parsed.conditions;
    const asset = cond?.asset || parsed.conditionAsset || parsed.toAsset || 'ETH';
    const target = cond?.value ?? parsed.targetPrice ?? 0;
    const op = cond?.operator || parsed.conditionOperator || (parsed.condition === 'above' ? 'gt' : 'lt');
    return ctx.replyWithMarkdown(
      `🛡️ *Confirm Limit Order*\n\nCondition: ${asset} ${op} $${target}\nAmount: ${parsed.amount} ${parsed.fromAsset || 'ETH'}\n\nSet this order?`,
      Markup.inlineKeyboard([
        Markup.button.callback('✅ Confirm Order', 'confirm_limit_order'),
        Markup.button.callback('❌ Cancel', 'cancel_action'),
      ])
    );
  }

  if (parsed.intent === 'swap_and_stake') {
    return ctx.replyWithMarkdown(
      `⚡ *Confirm Swap & Stake*\n\n${parsed.amount} ${parsed.fromAsset} → ${parsed.toAsset}`,
      Markup.inlineKeyboard([
        Markup.button.callback('✅ Confirm', 'confirm_swap_and_stake'),
        Markup.button.callback('❌ Cancel', 'cancel_swap'),
      ])
    );
  }

  return ctx.reply(`Intent detected: ${parsed.intent}. Open the web app to complete this action.`);
});

bot.action('confirm_dca', async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const state = await db.getConversationState(userId);
  if (!state?.parsedCommand || state.parsedCommand.intent !== 'dca') {
    return ctx.answerCbQuery('Session expired.');
  }

  try {
    const parsed = state.parsedCommand;
    const hours = FREQUENCY_TO_HOURS[String(parsed.frequency || 'daily')] || 24;

    await db.db.insert(db.dcaSchedules).values({
      telegramId: userId,
      fromAsset: parsed.fromAsset || 'USDC',
      fromNetwork: parsed.fromNetwork || parsed.fromChain || 'ethereum',
      toAsset: parsed.toAsset || 'BTC',
      toNetwork: parsed.toNetwork || parsed.toChain || 'bitcoin',
      amountPerOrder: String(parsed.amount ?? 0),
      intervalHours: hours,
      totalOrders: 100,
      isActive: 1,
      nextExecutionAt: new Date(Date.now() + hours * 60 * 60 * 1000),
    });

    await ctx.answerCbQuery('DCA Scheduled!');
    await ctx.editMessageText(`✅ DCA Scheduled: $${parsed.amount} ${parsed.toAsset} every ${parsed.frequency}.`);
  } catch (error) {
    logger.error('DCA Creation Error', error);
    await ctx.editMessageText('❌ Failed to schedule DCA.');
  } finally {
    await db.clearConversationState(userId);
  }
});

bot.action('confirm_limit_order', async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const state = await db.getConversationState(userId);
  if (!state?.parsedCommand || state.parsedCommand.intent !== 'limit_order') {
    return ctx.answerCbQuery('Session expired.');
  }

  try {
    const parsed = state.parsedCommand;
    const cond = parsed.conditions;
    const operator = cond?.operator || parsed.conditionOperator || (parsed.condition === 'above' ? 'gt' : 'lt');
    const targetValue = cond?.value ?? parsed.targetPrice ?? 0;
    const asset = cond?.asset || parsed.conditionAsset || parsed.toAsset || 'ETH';

    await db.db.insert(db.limitOrders).values({
      telegramId: userId,
      fromAsset: parsed.fromAsset || 'ETH',
      fromNetwork: parsed.fromNetwork || parsed.fromChain || 'ethereum',
      toAsset: parsed.toAsset || 'USDC',
      toNetwork: parsed.toNetwork || parsed.toChain || 'ethereum',
      fromAmount: String(parsed.amount ?? 0),
      conditionOperator: operator,
      conditionValue: targetValue,
      conditionAsset: asset,
      settleAddress: parsed.settleAddress || null,
      isActive: 1,
      status: 'pending',
    });

    await ctx.answerCbQuery('Order created');
    await ctx.editMessageText(`✅ Limit order created! Alert when ${asset} ${operator} $${targetValue}`);
  } catch (error) {
    logger.error('Limit Order Creation Error', error);
    await ctx.editMessageText('❌ Failed to create limit order.');
  } finally {
    await db.clearConversationState(userId);
  }
});

bot.action('confirm_stake', async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return ctx.answerCbQuery('Error');
  const state = await db.getConversationState(userId);
  if (!state?.parsedCommand || state.parsedCommand.intent !== 'stake') {
    return ctx.answerCbQuery('Session expired.');
  }

  try {
    const parsed = state.parsedCommand;
    await ctx.answerCbQuery('Staking queued');
    await ctx.editMessageText(
      `🥩 Staking request recorded for ${parsed.amount ?? 'all'} ${parsed.fromAsset} on ${parsed.fromChain || parsed.fromNetwork || 'ethereum'}.`
    );
  } finally {
    await db.clearConversationState(userId);
  }
});

bot.action('confirm_swap_and_stake', async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const state = await db.getConversationState(userId);
  if (!state?.parsedCommand || state.parsedCommand.intent !== 'swap_and_stake') {
    return ctx.answerCbQuery('Session expired.');
  }

  try {
    await ctx.answerCbQuery('Processing...');
    await ctx.editMessageText('⚙️ Creating swap & stake order...');

    const parsed = state.parsedCommand;
    const { getZapQuote, createZapTransaction, formatZapQuote } = await import('./services/stake-client');
    const fromNetwork = parsed.fromNetwork || parsed.fromChain || 'ethereum';
    const toNetwork = parsed.toNetwork || parsed.toChain || 'ethereum';

    const zapQuote = await getZapQuote(
      parsed.fromAsset,
      fromNetwork,
      parsed.toAsset,
      toNetwork,
      parsed.amount,
      SIDESHIFT_IP,
      toNetwork
    );

    await ctx.editMessageText(formatZapQuote(zapQuote), { parse_mode: 'Markdown' });

    const zapTx = await createZapTransaction(zapQuote, parsed.settleAddress, SIDESHIFT_IP);

    await db.createStakeOrder({
      telegramId: userId,
      sideshiftOrderId: zapTx.swapOrderId,
      quoteId: zapQuote.stakePool.poolId || zapTx.swapOrderId,
      fromAsset: parsed.fromAsset,
      fromNetwork,
      fromAmount: parsed.amount,
      swapToAsset: parsed.toAsset,
      swapToNetwork: toNetwork,
      stakeAsset: parsed.toAsset,
      stakeProtocol: zapQuote.protocolName,
      stakeNetwork: toNetwork,
      depositAddress: zapQuote.depositAddress,
      stakeAddress: parsed.settleAddress,
    });

    orderMonitor.trackOrder(zapTx.swapOrderId, userId);

    const swapOrderStatus = await getOrderStatus(zapTx.swapOrderId, SIDESHIFT_IP);
    const depositAddress =
      typeof swapOrderStatus.depositAddress === 'string'
        ? swapOrderStatus.depositAddress
        : swapOrderStatus.depositAddress?.address;
    const depositMemo =
      typeof swapOrderStatus.depositAddress === 'object'
        ? swapOrderStatus.depositAddress?.memo
        : null;

    await ctx.reply(
      `✅ *Swap & Stake Order Created!*\n\n*Order ID:* \`${zapTx.swapOrderId}\`\n\nSend *${parsed.amount} ${parsed.fromAsset}* to:\n\`${depositAddress}\`` +
        (depositMemo ? `\nMemo: \`${depositMemo}\`` : ''),
      { parse_mode: 'Markdown' }
    );
  } catch (error) {
    handleError('SwapAndStakeError', error as ErrorDetails, undefined, true, 'high');
    await ctx.editMessageText('❌ Failed to create swap & stake order. Please try again later.');
  } finally {
    await db.clearConversationState(userId);
  }
});

bot.action(['cancel_action', 'cancel_swap'], async (ctx) => {
  if (!ctx.from) return;
  await db.clearConversationState(ctx.from.id);
  await ctx.editMessageText('❌ Cancelled.');
});

async function start() {
  try {
    if (process.env['SENTRY_DSN']) {
      Sentry.init({ dsn: process.env['SENTRY_DSN'], tracesSampleRate: 1.0 });
    }

    await orderMonitor.loadPendingOrders();
    orderMonitor.start();
    await limitOrderWorker.start(bot);
    dcaScheduler.start();

    shutdownManager.register({
      name: 'OrderMonitor',
      stop: () => orderMonitor.gracefulStop(10000),
      timeout: 15000,
    });
    shutdownManager.register({
      name: 'LimitOrderWorker',
      stop: () => limitOrderWorker.stop(),
      timeout: 5000,
    });
    shutdownManager.register({
      name: 'DCAScheduler',
      stop: () => dcaScheduler.stop(),
      timeout: 5000,
    });

    const WEBHOOK_URL = process.env['WEBHOOK_URL'];
    if (WEBHOOK_URL) {
      const webhookPath = `/webhook/${BOT_TOKEN}`;
      app.use(bot.webhookCallback(webhookPath));
      await bot.telegram.setWebhook(`${WEBHOOK_URL}${webhookPath}`, { drop_pending_updates: true });
      logger.info(`🤖 Bot launched in Webhook mode at ${WEBHOOK_URL}`);
    } else {
      await bot.telegram.deleteWebhook({ drop_pending_updates: true });
      await bot.launch({ dropPendingUpdates: true });
      logger.info('🤖 Bot launched in Polling mode');
    }

    const server = app.listen(PORT, () => logger.info(`🌍 Server running on port ${PORT}`));

    shutdownManager.register({
      name: 'HTTPServer',
      stop: () =>
        new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        }),
      timeout: 5000,
    });
    shutdownManager.register({
      name: 'TelegrafBot',
      stop: () => {
        bot.stop('SHUTDOWN');
      },
      timeout: 5000,
    });

    registerProcessHandlers(async (signal: string) => {
      logger.info(`🛑 Shutdown initiated (${signal})`);
      await shutdownManager.shutdown(signal);
    });
  } catch (e) {
    handleError('StartupFailed', e as ErrorDetails, undefined, true, 'critical');
    process.exit(1);
  }
}

start();
