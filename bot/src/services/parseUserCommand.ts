import { parseWithLLM } from './groq-client';
import { parseDCA } from './nl-dca';
import { detectLimitOrder } from './nl-limit-orders';
import type { ParsedCommand, ParseResult } from '../types/ParsedCommand';
import type { ConversationMessage } from '../types/Message';
import logger from './logger';
import { validateAndSanitizeLLMInput, VALIDATION_LIMITS } from '../../../shared/utils/validation';

export type { ParsedCommand };

const REGEX_SWAP =
  /\b(?:swap|convert|sell|exchange)\s+(\d+(?:\.\d+)?%?|all|everything)\s+([A-Z]{2,10})(?:\s+on\s+([a-z0-9-]+))?\s+(?:to|for|into)\s+([A-Z]{2,10})(?:\s+on\s+([a-z0-9-]+))?\b/i;
const REGEX_STAKE = /\b(?:stake|zap)\s+(?:all\s+)?(\d+(?:\.\d+)?%?)?\s*([A-Z]{2,10})\b/i;

export async function parseUserCommand(
  userInput: string,
  conversationHistory: ConversationMessage[] = [],
  inputType: 'text' | 'voice' = 'text'
): Promise<ParseResult> {
  const { valid, sanitized, errors } = validateAndSanitizeLLMInput(userInput);

  if (!valid || sanitized.length > VALIDATION_LIMITS.COMMAND_MAX) {
    return {
      success: false,
      intent: 'unknown',
      confidence: 0,
      validationErrors: !valid ? errors : ['Input exceeds max length'],
      parsedMessage: 'Input validation failed',
      requiresConfirmation: false,
      originalInput: userInput,
    } as ParsedCommand;
  }

  const input = sanitized.toLowerCase().trim();

  const dcaMatch = parseDCA(input);
  if (dcaMatch) {
    return buildResult(userInput, { ...dcaMatch, intent: 'dca', confidence: 90 });
  }

  const limitOrderMatch = detectLimitOrder(input);
  if (limitOrderMatch) {
    return buildResult(userInput, { ...limitOrderMatch, intent: 'limit_order', confidence: 90 });
  }

  const stakeMatch = input.match(REGEX_STAKE);
  if (stakeMatch) {
    const isAll = /\b(?:all|everything)\b/.test(input);
    const rawAmt = stakeMatch[1];
    return buildResult(userInput, {
      intent: 'stake',
      amount: isAll || !rawAmt ? null : Number.parseFloat(rawAmt),
      amountType: isAll ? 'all' : rawAmt?.includes('%') ? 'percentage' : 'exact',
      fromAsset: stakeMatch[2]!.toUpperCase(),
      confidence: 95,
    });
  }

  const swapMatch = input.match(REGEX_SWAP);
  if (swapMatch && !/\b(?:if|when)\b/.test(input)) {
    const rawAmt = swapMatch[1]!;
    const isAll = rawAmt === 'all' || rawAmt === 'everything';
    const fromNetwork = swapMatch[3] || null;
    const toNetwork = swapMatch[5] || fromNetwork;
    return buildResult(userInput, {
      intent: 'swap',
      amount: isAll ? null : Number.parseFloat(rawAmt),
      amountType: isAll ? 'all' : rawAmt.includes('%') ? 'percentage' : 'exact',
      fromAsset: swapMatch[2]!.toUpperCase(),
      fromChain: fromNetwork,
      toAsset: swapMatch[4]!.toUpperCase(),
      toChain: toNetwork,
      confidence: 95,
    });
  }

  logger.info('Fallback to LLM for:', userInput);
  try {
    const result = await parseWithLLM(userInput, conversationHistory, inputType);
    return { ...result, originalInput: userInput };
  } catch (error) {
    logger.error('LLM Fallback Error', error);
    return buildResult(userInput, { intent: 'unknown', confidence: 0, validationErrors: ['Parsing failed'] });
  }
}

function buildResult(userInput: string, config: Partial<ParsedCommand>): ParsedCommand {
  return {
    success: true,
    fromAsset: null,
    toAsset: null,
    amount: null,
    amountType: null,
    validationErrors: [],
    requiresConfirmation: false,
    parsedMessage: `Determined Intent: ${config.intent}`,
    ...config,
    originalInput: userInput,
  } as ParsedCommand;
}
