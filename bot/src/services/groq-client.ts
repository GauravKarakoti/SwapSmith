import Groq from 'groq-sdk';
import fs from 'fs';
import logger, { handleError } from './logger';
import { loadSecret } from '@shared/utils/secrets-loader';
import { sanitizeLLMPrompt, validateAndSanitizeLLMInput } from '@shared/utils/validation';
import type { ParsedCommand } from '../types/ParsedCommand';
import type { ConversationMessage, GroqMessage } from '../types/Message';
import { analyzeCommand, generateContextualHelp } from './contextual-help';

const GROQ_MODEL = process.env['GROQ_MODEL'] || 'llama-3.3-70b-versatile';

function getGroqClient(): Groq {
  const apiKey = loadSecret('groq_api_key', 'GROQ_API_KEY');
  return new Groq({ apiKey });
}

const SYSTEM_PROMPT = `
You are SwapSmith, a deterministic DeFi AI agent. Parse natural language into strictly valid JSON.
No markdown fences or prose.

SUPPORTED INTENTS: "swap", "portfolio", "checkout", "yield_scout", "yield_deposit", "yield_migrate", "dca", "limit_order", "swap_and_stake", "stake", "bridge", "unknown".

RULES:
1. If ambiguous, set low confidence and requiresConfirmation: true.
2. Map conditions ("when", "if", "above", "below") to conditions.
3. Map cross-chain source/destination chains to fromNetwork and toNetwork.
4. Map .eth, .lens, or 0x addresses to settleAddress.
`;

export async function parseWithLLM(
  userInput: string,
  conversationHistory: ConversationMessage[] = [],
  inputType: 'text' | 'voice' = 'text'
): Promise<ParsedCommand> {
  const { valid, sanitized, errors } = validateAndSanitizeLLMInput(userInput);
  if (!valid) {
    return buildFallbackCommand(userInput, errors);
  }

  const systemContent =
    inputType === 'voice'
      ? `${SYSTEM_PROMPT}\nVOICE MODE ACTIVE: Be lenient with phonetic typos.`
      : SYSTEM_PROMPT;

  try {
    const messages: GroqMessage[] = [
      { role: 'system', content: systemContent },
      ...conversationHistory,
      { role: 'user', content: sanitizeLLMPrompt(sanitized) },
    ];

    const completion = await getGroqClient().chat.completions.create({
      messages,
      model: GROQ_MODEL,
      response_format: { type: 'json_object' },
      temperature: 0.1,
    });

    const parsed = JSON.parse(completion.choices[0]?.message.content || '{}');
    return validateParsedCommand(parsed, userInput, inputType);
  } catch (error) {
    logger.error('Groq Parsing Error:', error);
    return buildFallbackCommand(userInput, ['AI parsing failed']);
  }
}

export async function transcribeAudio(mp3FilePath: string): Promise<string> {
  try {
    const transcription = await getGroqClient().audio.transcriptions.create({
      file: fs.createReadStream(mp3FilePath),
      model: 'whisper-large-v3',
      response_format: 'json',
    });
    return transcription.text;
  } catch (error) {
    await handleError('TranscriptionError', { filePath: mp3FilePath }, undefined, false, 'low');
    throw error;
  }
}

function validateParsedCommand(
  parsed: Partial<ParsedCommand>,
  userInput: string,
  inputType: 'text' | 'voice'
): ParsedCommand {
  const errors = [...(parsed.validationErrors || [])];
  if (!parsed.intent) errors.push('Could not determine intent.');

  const success = parsed.success !== false && errors.length === 0;
  const confidence = errors.length > 0 ? Math.max(0, (parsed.confidence || 0) - 30) : parsed.confidence || 100;

  const result = {
    ...parsed,
    success,
    intent: parsed.intent || 'unknown',
    confidence,
    validationErrors: errors,
    parsedMessage: parsed.parsedMessage || '',
    requiresConfirmation: parsed.requiresConfirmation || false,
    originalInput: userInput,
  } as ParsedCommand;

  if (errors.length > 0) {
    try {
      const analysis = analyzeCommand(result);
      result.validationErrors.push(generateContextualHelp(analysis, userInput, inputType));
    } catch (e) {
      logger.error('ContextualHelpGenerationError', e);
    }
  }

  return result;
}

function buildFallbackCommand(userInput: string, errors: string[]): ParsedCommand {
  return {
    success: false,
    intent: 'unknown',
    confidence: 0,
    validationErrors: errors,
    parsedMessage: 'Invalid or unparsable input',
    requiresConfirmation: false,
    originalInput: userInput,
  } as ParsedCommand;
}
