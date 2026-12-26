import { authenticatedFetch } from './api-client';
import logger from './logger';

export interface RewardResult {
  success: boolean;
  message: string;
  pointsEarned?: number;
  tokensEarned?: string;
  txHash?: string;
  alreadyClaimed?: boolean;
}

async function postRewardAction(
  endpoint: string,
  body?: Record<string, unknown>,
  fallbackMessage = 'Reward action failed'
): Promise<RewardResult> {
  try {
    const response = await authenticatedFetch(endpoint, {
      method: 'POST',
      ...(body
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    });

    if (!response.ok) {
      return { success: false, message: fallbackMessage };
    }
    return (await response.json()) as RewardResult;
  } catch (error) {
    logger.error(`Error calling ${endpoint}`, {
      error: error instanceof Error ? error.message : String(error),
    });
    return { success: false, message: fallbackMessage };
  }
}

export const trackDailyLogin = () =>
  postRewardAction('/api/rewards/daily-login', undefined, 'Failed to track daily login');

export const trackWalletConnection = (walletAddress: string) =>
  postRewardAction(
    '/api/rewards/wallet-connected',
    { walletAddress },
    'Failed to track wallet connection'
  );

export const trackTerminalUsage = () =>
  postRewardAction('/api/rewards/terminal-used', undefined, 'Failed to track terminal usage');

export const trackNotificationEnabled = () =>
  postRewardAction(
    '/api/rewards/notification-enabled',
    undefined,
    'Failed to track notification enable'
  );

export const claimRewardTokens = (walletAddress: string) =>
  postRewardAction('/api/rewards/claim', { walletAddress }, 'Failed to claim SMTH rewards');

export function showRewardNotification(result: RewardResult) {
  if (result.success && result.pointsEarned) {
    logger.info('Reward earned', {
      message: result.message,
      points: result.pointsEarned,
      txHash: result.txHash,
    });

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('rewardEarned', {
          detail: {
            message: result.message,
            points: result.pointsEarned,
            tokens: result.tokensEarned,
            txHash: result.txHash,
          },
        })
      );
    }
  }
}

export async function initializeRewards() {
  const loginResult = await trackDailyLogin();
  if (loginResult.success && !loginResult.alreadyClaimed) {
    showRewardNotification(loginResult);
  }
}
