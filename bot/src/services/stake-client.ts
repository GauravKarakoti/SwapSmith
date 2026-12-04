import {
  YieldPool,
  YieldProtocol,
  getProtocolInfo,
  enrichPoolWithDepositAddress,
  YIELD_PROTOCOLS,
  findBestYieldPool,
  isPlaceholderAddress,
} from './yield-client';
import { createQuote, createOrder, getOrderStatus, SideShiftQuote } from './sideshift-client';
import logger from './logger';
import * as db from './database';

export interface ZapTransaction {
  swapOrderId: string;
  swapQuote: SideShiftQuote;
  stakePool: YieldPool;
  stakeTransactionData?: {
    to: string;
    value: string;
    data: string;
  };
  status: 'pending_swap' | 'swap_complete' | 'pending_stake' | 'completed' | 'failed';
}

export interface ZapQuote {
  fromAsset: string;
  fromNetwork: string;
  toAsset: string;
  toNetwork: string;
  fromAmount: string;
  expectedReceive: string;
  stakePool: YieldPool;
  estimatedApy: number;
  estimatedAnnualYield: string;
  depositAddress: string;
  protocolName: string;
  steps: ZapStep[];
}

export interface ZapStep {
  step: number;
  action: 'swap' | 'stake';
  description: string;
  status: 'pending' | 'ready' | 'completed' | 'failed';
}

export interface StakeOrder {
  id?: number;
  telegramId: number;
  sideshiftOrderId: string;
  quoteId: string;
  fromAsset: string;
  fromNetwork: string;
  fromAmount: number;
  swapToAsset: string;
  swapToNetwork: string;
  stakeAsset: string;
  stakeProtocol: string;
  stakeNetwork: string;
  settleAmount?: string;
  depositAddress: string;
  depositMemo?: string;
  stakeAddress?: string;
  stakeTxHash?: string;
  swapStatus: 'pending' | 'processing' | 'settled' | 'failed';
  stakeStatus: 'pending' | 'submitted' | 'confirmed' | 'failed';
  createdAt?: Date;
  updatedAt?: Date;
  completedAt?: Date;
}

export async function getZapQuote(
  fromAsset: string,
  fromNetwork: string,
  toAsset: string,
  toNetwork: string,
  amount: number,
  userIP: string,
  stakeChain?: string
): Promise<ZapQuote> {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Zap amount must be a positive number');
  }

  const swapQuote = await createQuote(
    fromAsset,
    fromNetwork,
    toAsset,
    toNetwork,
    amount,
    userIP
  );

  if (swapQuote.error) {
    throw new Error(`Quote error: ${swapQuote.error.message}`);
  }

  const stakeNetwork = stakeChain || toNetwork;
  const stakePool = await findBestYieldPool(toAsset, stakeNetwork);

  if (!stakePool) {
    throw new Error(`No yield pool found for ${toAsset} on ${stakeNetwork}`);
  }

  const enrichedPool = enrichPoolWithDepositAddress(stakePool);
  const protocol = getProtocolInfo(enrichedPool);

  if (!enrichedPool.depositAddress || isPlaceholderAddress(enrichedPool.depositAddress)) {
    throw new Error(
      `Protocol ${enrichedPool.project} on ${stakeNetwork} is not yet supported. ` +
        `Please try a different protocol or network.`
    );
  }

  const amountNum = parseFloat(swapQuote.settleAmount || '0');
  const estimatedAnnualYield = Number.isFinite(amountNum)
    ? ((amountNum * enrichedPool.apy) / 100).toFixed(2)
    : '0.00';

  return {
    fromAsset,
    fromNetwork,
    toAsset,
    toNetwork,
    fromAmount: amount.toString(),
    expectedReceive: swapQuote.settleAmount || '0',
    stakePool: enrichedPool,
    estimatedApy: enrichedPool.apy,
    estimatedAnnualYield,
    depositAddress: enrichedPool.depositAddress,
    protocolName: protocol?.name || enrichedPool.project,
    steps: [
      {
        step: 1,
        action: 'swap',
        description: `Swap ${amount} ${fromAsset} to ${toAsset}`,
        status: 'ready',
      },
      {
        step: 2,
        action: 'stake',
        description: `Deposit ${toAsset} to ${protocol?.name || enrichedPool.project} for ${enrichedPool.apy.toFixed(2)}% APY`,
        status: 'pending',
      },
    ],
  };
}

export async function createZapTransaction(
  zapQuote: ZapQuote,
  settleAddress: string,
  userIP: string
): Promise<ZapTransaction> {
  const numericAmount = parseFloat(zapQuote.fromAmount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new Error('Invalid amount in zap quote');
  }

  const swapQuote = await createQuote(
    zapQuote.fromAsset,
    zapQuote.fromNetwork,
    zapQuote.toAsset,
    zapQuote.toNetwork,
    numericAmount,
    userIP
  );

  if (swapQuote.error) {
    throw new Error(`Quote error: ${swapQuote.error.message}`);
  }

  if (!swapQuote.id) {
    throw new Error('Quote response missing quote ID');
  }

  const swapOrder = await createOrder(
    swapQuote.id,
    settleAddress,
    settleAddress,
    userIP
  );

  if (!swapOrder.id) {
    throw new Error('Failed to create swap order');
  }

  return {
    swapOrderId: swapOrder.id,
    swapQuote,
    stakePool: zapQuote.stakePool,
    stakeTransactionData: {
      to: zapQuote.depositAddress,
      value: '0',
      data: '0x',
    },
    status: 'pending_swap',
  };
}

export async function getZapTransactionStatus(zapTx: ZapTransaction): Promise<ZapTransaction> {
  try {
    const swapStatus = await getOrderStatus(zapTx.swapOrderId);

    if (swapStatus.status === 'settled') {
      return {
        ...zapTx,
        status: 'swap_complete',
      };
    }
    if (swapStatus.status === 'failed') {
      return {
        ...zapTx,
        status: 'failed',
      };
    }

    return zapTx;
  } catch (error) {
    logger.error('Error getting zap transaction status:', error);
    return zapTx;
  }
}

export function formatZapQuote(zapQuote: ZapQuote): string {
  return (
    `⚡ *Swap & Stake Quote*\n\n` +
    `*Swap:*\n` +
    `  From: ${zapQuote.fromAmount} ${zapQuote.fromAsset} (${zapQuote.fromNetwork})\n` +
    `  To: ~${zapQuote.expectedReceive} ${zapQuote.toAsset} (${zapQuote.toNetwork})\n\n` +
    `*Stake:*\n` +
    `  Protocol: ${zapQuote.protocolName}\n` +
    `  APY: *${zapQuote.estimatedApy.toFixed(2)}%*\n` +
    `  Est. Annual Yield: $${zapQuote.estimatedAnnualYield}\n\n` +
    `*Steps:*\n` +
    `1. 🔄 Swap ${zapQuote.fromAsset} → ${zapQuote.toAsset}\n` +
    `2. 📈 Deposit to ${zapQuote.protocolName}\n\n` +
    `Ready to proceed?`
  );
}

export async function canExecuteStake(stakeOrder: StakeOrder): Promise<boolean> {
  if (stakeOrder.swapStatus !== 'settled') {
    return false;
  }

  try {
    const swapStatus = await getOrderStatus(stakeOrder.sideshiftOrderId);
    return swapStatus.status === 'settled';
  } catch (error) {
    logger.error('Error checking stake eligibility:', error);
    return false;
  }
}

export function getProtocolsByChain(chain: string): YieldProtocol[] {
  return YIELD_PROTOCOLS.filter((p) => p.chain.toLowerCase() === chain.toLowerCase());
}

export function getBestProtocol(_symbol: string, chain: string): YieldProtocol | null {
  const protocols = getProtocolsByChain(chain);
  return protocols[0] || null;
}

export async function buildStakingTransaction(
  protocol: string,
  amount: string,
  userAddress: string,
  stakeAddress: string
): Promise<{ to: string; data: string; value: string }> {
  const protocolLower = protocol.toLowerCase();

  if (protocolLower.includes('lido')) {
    const sanitizedAddress = userAddress.replace(/^0x/i, '').padStart(64, '0');
    return {
      to: stakeAddress,
      data: '0xa1903eab' + sanitizedAddress,
      value: amount,
    };
  }

  if (protocolLower.includes('aave')) {
    const cleanAmount = amount.replace(/^0x/i, '').padStart(64, '0');
    return {
      to: stakeAddress,
      data: '0xa0712d68' + cleanAmount,
      value: '0',
    };
  }

  if (protocolLower.includes('compound')) {
    return {
      to: stakeAddress,
      data: '0x',
      value: amount,
    };
  }

  if (protocolLower.includes('yearn')) {
    return {
      to: stakeAddress,
      data: '0x',
      value: '0',
    };
  }

  return {
    to: stakeAddress,
    data: '0x',
    value: amount,
  };
}

export function formatStakingInstructions(
  stakeOrder: StakeOrder,
  settleAmount: string
): string {
  return (
    `📈 *Staking Instructions*\n\n` +
    `*Order:* \`${stakeOrder.sideshiftOrderId}\`\n` +
    `*Amount to Stake:* ${settleAmount} ${stakeOrder.stakeAsset}\n` +
    `*Protocol:* ${stakeOrder.stakeProtocol}\n` +
    `*Network:* ${stakeOrder.stakeNetwork}\n\n` +
    `🎯 *Steps to Complete:*\n` +
    `1. Open your wallet\n` +
    `2. Go to ${stakeOrder.stakeProtocol} platform\n` +
    `3. Deposit: ${settleAmount} ${stakeOrder.stakeAsset}\n` +
    `4. Confirm the transaction\n\n` +
    `💡 *Wallet Address for Staking:*\n` +
    `\`${stakeOrder.stakeAddress || ''}\`\n\n` +
    `✨ You'll earn ${stakeOrder.stakeAsset} rewards automatically!`
  );
}

export async function executeStakingTransaction(
  stakeOrder: StakeOrder,
  txHash?: string
): Promise<StakeOrder | null> {
  try {
    logger.info(`[StakeClient] Executing staking transaction for order ${stakeOrder.sideshiftOrderId}`);

    if (txHash) {
      await db.updateStakeOrderStakeStatus(stakeOrder.sideshiftOrderId, 'submitted', txHash);
      return { ...stakeOrder, stakeTxHash: txHash, stakeStatus: 'submitted' };
    }

    await db.updateStakeOrderStakeStatus(stakeOrder.sideshiftOrderId, 'pending');
    return { ...stakeOrder, stakeStatus: 'pending' };
  } catch (error) {
    logger.error(
      `[StakeClient] Error executing staking transaction: ${
        error instanceof Error ? error.message : 'Unknown error'
      }`
    );
    throw error;
  }
}

export function isAutoStakingAvailable(protocol: string, network: string): boolean {
  const autoStakingProtocols = ['lido', 'rocket-pool'];
  const supportedNetworks = ['ethereum', 'mainnet'];

  return (
    autoStakingProtocols.some((p) => protocol.toLowerCase().includes(p)) &&
    supportedNetworks.includes(network.toLowerCase())
  );
}

export function getEstimatedStakingFee(protocol: string, _amount: string): number {
  const baseFee = 5;
  const protocolLower = protocol.toLowerCase();

  if (protocolLower.includes('lido')) return baseFee + 2;
  if (protocolLower.includes('aave')) return baseFee + 5;
  if (protocolLower.includes('compound')) return baseFee + 3;

  return baseFee;
}