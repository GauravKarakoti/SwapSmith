import { ethers } from 'ethers';
import dotenv from 'dotenv';
import logger from './logger';

dotenv.config();

const RepABI = [
  'function recordSwap(address agent, bool success) external',
  'function batchRecordSwaps(address[] calldata agents, bool[] calldata successes) external',
  'function slashAgent(address agent) external',
  'function getReputation(address agent) external view returns (uint64 totalSwaps, uint64 successSwaps, uint64 slashCount)',
];

export interface AgentReputationStats {
  total: number;
  success: number;
  slashes: number;
  score: string;
}

class ReputationService {
  private provider: ethers.Provider | null = null;
  private wallet: ethers.Wallet | null = null;
  private contract: ethers.Contract | null = null;
  private isConfigured = false;

  constructor() {
    this.init();
  }

  private init() {
    const address = process.env['REPUTATION_CONTRACT_ADDRESS'];
    const rpcUrl = process.env['SEPOLIA_RPC_URL'];
    const privateKey = process.env['REPUTATION_OWNER_PRIVATE_KEY'];

    if (!address || !rpcUrl || !privateKey) {
      logger.warn('[ReputationService] Missing configuration. On-chain reputation logging is disabled.', {
        hasAddress: !!address,
        hasRpc: !!rpcUrl,
        hasKey: !!privateKey,
      });
      return;
    }

    try {
      this.provider = new ethers.JsonRpcProvider(rpcUrl);
      this.wallet = new ethers.Wallet(privateKey, this.provider);
      this.contract = new ethers.Contract(address, RepABI, this.wallet);
      this.isConfigured = true;

      logger.info('[ReputationService] Initialized on-chain connection', {
        address,
        wallet: this.wallet.address,
      });
    } catch (error) {
      logger.error(
        '[ReputationService] Failed to initialize ethers objects',
        error instanceof Error ? error : new Error(String(error))
      );
    }
  }

  public async recordSwapOutcome(agent: string, success: boolean): Promise<string | null> {
    if (!this.isConfigured || !this.contract) {
      logger.debug('[ReputationService] Ignoring recordSwapOutcome (not configured)');
      return null;
    }

    try {
      const tx = await this.contract['recordSwap']!(agent, success);
      const receipt = await tx.wait();
      if (receipt.status === 1) {
        logger.info(`[ReputationService] Reputation updated for ${agent} (tx=${tx.hash})`);
        return tx.hash as string;
      }
      logger.error(`[ReputationService] recordSwap reverted. Hash: ${tx.hash}`);
      return null;
    } catch (error) {
      logger.error(
        '[ReputationService] Error recording swap outcome',
        error instanceof Error ? error : new Error(String(error))
      );
      return null;
    }
  }

  public async batchRecordSwapOutcomes(
    agents: string[],
    successes: boolean[]
  ): Promise<string | null> {
    if (!this.isConfigured || !this.contract || agents.length === 0) return null;

    try {
      const tx = await this.contract['batchRecordSwaps']!(agents, successes);
      const receipt = await tx.wait();
      return receipt.status === 1 ? (tx.hash as string) : null;
    } catch (error) {
      logger.error(
        '[ReputationService] Error batch recording swaps',
        error instanceof Error ? error : new Error(String(error))
      );
      return null;
    }
  }

  public async slashAgent(agent: string): Promise<string | null> {
    if (!this.isConfigured || !this.contract) return null;

    try {
      const tx = await this.contract['slashAgent']!(agent);
      const receipt = await tx.wait();
      return receipt.status === 1 ? (tx.hash as string) : null;
    } catch (error) {
      logger.error(
        '[ReputationService] Error slashing agent',
        error instanceof Error ? error : new Error(String(error))
      );
      return null;
    }
  }

  public async getReputation(agent: string): Promise<AgentReputationStats | null> {
    if (!this.isConfigured || !this.contract) return null;

    try {
      const [totalRaw, successRaw, slashRaw] = await this.contract['getReputation']!(agent);
      const total = BigInt(totalRaw);
      const success = BigInt(successRaw);
      const slashes = BigInt(slashRaw);

      let score = '0.0';
      if (total > 0n) {
        const basisPoints = (success * 1000n) / total;
        score = (Number(basisPoints) / 10).toFixed(1);
      }

      return {
        total: Number(total),
        success: Number(success),
        slashes: Number(slashes),
        score,
      };
    } catch (error) {
      logger.error(
        `[ReputationService] Failed to fetch reputation for ${agent}`,
        error instanceof Error ? error : new Error(String(error))
      );
      return null;
    }
  }

  public getBotAddress(): string | null {
    return this.wallet ? this.wallet.address : null;
  }
}

export const reputationService = new ReputationService();
