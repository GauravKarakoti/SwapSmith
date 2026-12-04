import { Request, Response, NextFunction } from 'express';
import { ZodSchema } from 'zod';
import {
  ParseCommandRequestSchema,
  SaveChatHistorySchema,
  sanitizeInput,
  VALIDATION_LIMITS,
  safeParse,
} from '../../../shared/utils/validation';
import logger from '../services/logger';

export function validateRequest(schema: ZodSchema) {
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      const validationResult = safeParse(schema, req.body);

      if (!validationResult.success) {
        return res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: validationResult.errors,
        });
      }

      (req as any).validatedBody = validationResult.data;
      return next();
    } catch (error) {
      logger.error('Validation middleware error:', error);
      return res.status(500).json({
        success: false,
        error: 'Internal validation error',
      });
    }
  };
}

export function validateParseCommandRequest() {
  return validateRequest(ParseCommandRequestSchema);
}

export function validateSaveChatHistory() {
  return validateRequest(SaveChatHistorySchema);
}

export function sanitizeRequestBody(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.body && typeof req.body === 'object') {
      req.body = sanitizeObjectStrings(req.body);
    }
    return next();
  } catch (error) {
    logger.error('Input sanitization error:', error);
    return res.status(400).json({
      success: false,
      error: 'Invalid input format',
    });
  }
}

function sanitizeObjectStrings(obj: unknown): unknown {
  if (typeof obj === 'string') {
    return sanitizeInput(obj);
  }

  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeObjectStrings(item));
  }

  if (obj !== null && typeof obj === 'object') {
    const record = obj as Record<string, unknown>;
    const sanitized: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      sanitized[key] = sanitizeObjectStrings(record[key]);
    }
    return sanitized;
  }

  return obj;
}

export function enforceInputLimits(req: Request, res: Response, next: NextFunction) {
  try {
    const contentLength = parseInt(req.get('content-length') || '0', 10);

    if (Number.isFinite(contentLength) && contentLength > VALIDATION_LIMITS.INPUT_MAX * 10) {
      return res.status(413).json({
        success: false,
        error: 'Payload too large',
      });
    }

    return next();
  } catch (error) {
    logger.error('Input limit enforcement error:', error);
    return res.status(400).json({
      success: false,
      error: 'Invalid request',
    });
  }
}

export function rateLimit(maxRequests: number, windowMs: number) {
  const requests: Map<string, number[]> = new Map();

  return (req: Request, res: Response, next: NextFunction) => {
    const clientId = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const windowStart = now - windowMs;

    const validTimestamps = (requests.get(clientId) || []).filter((ts) => ts > windowStart);

    if (validTimestamps.length >= maxRequests) {
      const oldest = validTimestamps[0] ?? now;
      const retryAfter = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      requests.set(clientId, validTimestamps);
      return res.status(429).json({
        success: false,
        error: 'Too many requests. Please try again later.',
        retryAfter,
      });
    }

    validTimestamps.push(now);
    requests.set(clientId, validTimestamps);

    if (requests.size > 1000) {
      for (const [key, timestamps] of requests.entries()) {
        const active = timestamps.filter((t) => t > windowStart);
        if (active.length === 0) {
          requests.delete(key);
        } else {
          requests.set(key, active);
        }
      }
    }

    return next();
  };
}

export function validateLLMInput(req: Request, res: Response, next: NextFunction) {
  try {
    const userInput = req.body?.userInput;

    if (!userInput || typeof userInput !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'userInput is required and must be a string',
      });
    }

    if (userInput.trim().length === 0) {
      return res.status(400).json({
        success: false,
        error: 'userInput cannot be empty',
      });
    }

    if (userInput.length > VALIDATION_LIMITS.COMMAND_MAX) {
      return res.status(400).json({
        success: false,
        error: `userInput exceeds maximum length of ${VALIDATION_LIMITS.COMMAND_MAX}`,
      });
    }

    if (hasSuspiciousPatterns(userInput)) {
      logger.warn('Suspicious input pattern detected', { userInput: userInput.substring(0, 100) });
      return res.status(400).json({
        success: false,
        error: 'Invalid input format',
      });
    }

    return next();
  } catch (error) {
    logger.error('LLM input validation error:', error);
    return res.status(500).json({
      success: false,
      error: 'Internal validation error',
    });
  }
}

function hasSuspiciousPatterns(input: string): boolean {
  if (
    /((system|admin|root|sudo)\s*:)/i.test(input) ||
    /ignore.*instruction/i.test(input) ||
    /forget.*instruction/i.test(input) ||
    /override.*instruction/i.test(input) ||
    /you are now.*:/i.test(input)
  ) {
    return true;
  }

  const specialCharCount = (input.match(/[!@#$%^&*()_+=[\]{};:'",.<>?/\\|`~-]/g) || []).length;
  if (specialCharCount > input.length / 2) {
    return true;
  }

  const whitespaceCount = (input.match(/\s/g) || []).length;
  if (whitespaceCount > input.length / 2) {
    return true;
  }

  if (/(.)\1{100,}/.test(input)) {
    return true;
  }

  return false;
}

export function validateConversationSize(req: Request, res: Response, next: NextFunction) {
  try {
    const messageHistory = req.body?.messageHistory;

    if (messageHistory && Array.isArray(messageHistory)) {
      if (messageHistory.length > VALIDATION_LIMITS.HISTORY_SIZE_MAX) {
        return res.status(400).json({
          success: false,
          error: `Message history exceeds maximum size of ${VALIDATION_LIMITS.HISTORY_SIZE_MAX}`,
        });
      }
    }

    return next();
  } catch (error) {
    logger.error('Conversation size validation error:', error);
    return res.status(400).json({
      success: false,
      error: 'Invalid message history format',
    });
  }
}

export function validateParseCommand() {
  return [
    enforceInputLimits,
    sanitizeRequestBody,
    validateLLMInput,
    validateConversationSize,
    validateParseCommandRequest(),
  ];
}

export function validateSaveChat() {
  return [
    enforceInputLimits,
    sanitizeRequestBody,
    validateSaveChatHistory(),
  ];
}

export { sanitizeInput } from '../../../shared/utils/validation';