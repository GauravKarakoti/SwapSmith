import { ethers } from 'ethers';
import { resolveNickname } from './database';
import logger from './logger';

const ethProvider = new ethers.JsonRpcProvider(process.env['ETH_RPC_URL'] || 'https://eth.llamarpc.com');
const polygonProvider = new ethers.JsonRpcProvider(
  process.env['POLYGON_RPC_URL'] || 'https://polygon-rpc.com'
);

const NAMING_SERVICES = {
  ENS: ['.eth'],
  LENS: ['.lens'],
  UNSTOPPABLE: [
    '.crypto',
    '.nft',
    '.blockchain',
    '.bitcoin',
    '.coin',
    '.wallet',
    '.888',
    '.dao',
    '.x',
    '.zil',
    '.polygon',
  ],
};

export async function resolveENS(ensName: string): Promise<string | null> {
  try {
    return await ethProvider.resolveName(ensName);
  } catch (error) {
    logger.error('ENS resolution error:', error);
    return null;
  }
}

export async function resolveLens(lensHandle: string): Promise<string | null> {
  logger.info(`Lens resolution requested for: ${lensHandle}`);
  return null;
}

export async function resolveUnstoppableDomain(domain: string): Promise<string | null> {
  try {
    return await polygonProvider.resolveName(domain);
  } catch (error) {
    logger.error('Unstoppable Domain resolution error:', error);
    return null;
  }
}

export function isNamingService(input: string): boolean {
  if (!input) return false;
  const lower = input.toLowerCase();
  return (
    NAMING_SERVICES.ENS.some((s) => lower.endsWith(s)) ||
    NAMING_SERVICES.LENS.some((s) => lower.endsWith(s)) ||
    NAMING_SERVICES.UNSTOPPABLE.some((s) => lower.endsWith(s))
  );
}

export async function resolveAddress(
  telegramId: number,
  input: string
): Promise<{
  address: string | null;
  type: 'nickname' | 'ens' | 'lens' | 'unstoppable' | 'raw';
  originalInput?: string;
}> {
  const trimmedInput = input.trim();
  const lower = trimmedInput.toLowerCase();

  const nicknameAddress = await resolveNickname(telegramId, trimmedInput);
  if (nicknameAddress) {
    return { address: nicknameAddress, type: 'nickname', originalInput: trimmedInput };
  }

  if (NAMING_SERVICES.ENS.some((s) => lower.endsWith(s))) {
    return { address: await resolveENS(trimmedInput), type: 'ens', originalInput: trimmedInput };
  }

  if (NAMING_SERVICES.LENS.some((s) => lower.endsWith(s))) {
    return { address: await resolveLens(trimmedInput), type: 'lens', originalInput: trimmedInput };
  }

  if (NAMING_SERVICES.UNSTOPPABLE.some((s) => lower.endsWith(s))) {
    return {
      address: await resolveUnstoppableDomain(trimmedInput),
      type: 'unstoppable',
      originalInput: trimmedInput,
    };
  }

  return { address: trimmedInput, type: 'raw' };
}
