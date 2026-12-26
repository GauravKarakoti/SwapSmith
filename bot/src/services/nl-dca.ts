import type { ParsedCommand } from './parseUserCommand';

export interface DCAScheduleNLConfig {
  asset: string;
  targetAsset: string;
  amount: number;
  amountType: 'exact' | 'percentage';
  frequency: 'daily' | 'weekly' | 'bi-weekly' | 'monthly' | 'quarterly';
  dayOfWeek?: number;
  dayOfMonth?: number;
}

const DCA_PATTERNS = [
  /\$(\d+(?:\.\d+)?)\s+(?:per|every|each)\s+(day|week|bi-?week|month|quarter|daily|weekly|monthly|quarterly)/i,
  /(?:invest|buy|swap|convert|dca)\s+\$(\d+(?:\.\d+)?)\s+(?:in|of|into)?\s+([A-Z]{2,10})?\s+(?:every|per|each|daily|weekly|bi-?weekly|monthly|quarterly|each\s+)?(\w+)?/i,
  /(?:invest|buy|swap|convert|dca)\s+([0-9]+(?:\.[0-9]+)?)\s+([A-Z]{2,10})\s+(?:every|per|each|daily|weekly|bi-?weekly|monthly|quarterly|each\s+)?(\w+)?/i,
  /dca\s+(?:into|in)\s+([A-Z]{2,10})\s+[-–:]\s*\$(\d+(?:\.\d+)?)\s+(?:per|every)?\s*(\w+)/i,
  /(?:recurring|scheduled|set\s+up)\s+(?:buy|investment|dca)\s+(?:of)?\s*\$(\d+(?:\.\d+)?)\s+(?:every\s+)?(\w+)/i,
];

const FREQUENCY_MAP: Record<string, 'daily' | 'weekly' | 'bi-weekly' | 'monthly' | 'quarterly'> = {
  day: 'daily',
  daily: 'daily',
  week: 'weekly',
  weekly: 'weekly',
  'bi-week': 'bi-weekly',
  'bi-weekly': 'bi-weekly',
  biweekly: 'bi-weekly',
  month: 'monthly',
  monthly: 'monthly',
  quarter: 'quarterly',
  quarterly: 'quarterly',
};

const RESERVED_KEYWORDS = new Set([
  'DCA',
  'BUY',
  'SELL',
  'INVEST',
  'SWAP',
  'CONVERT',
  'EVERY',
  'DAILY',
  'WEEKLY',
  'MONTHLY',
  'QUARTERLY',
  'OF',
  'IN',
  'INTO',
  'PER',
  'EACH',
]);

export function parseDCA(input: string): Partial<ParsedCommand> | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const lowerInput = trimmed.toLowerCase();
  const config: Partial<ParsedCommand> = { intent: 'dca' };
  let matchFound = false;

  for (let i = 0; i < DCA_PATTERNS.length; i++) {
    const match = trimmed.match(DCA_PATTERNS[i]!);
    if (!match) continue;

    if (i === 0) {
      config.amount = Number.parseFloat(match[1]!);
      const freq = FREQUENCY_MAP[match[2]!.toLowerCase()];
      if (freq) config.frequency = freq;
    } else if (i === 4) {
      config.amount = Number.parseFloat(match[1]!);
      const freq = FREQUENCY_MAP[match[2]?.toLowerCase() ?? ''];
      if (freq) config.frequency = freq;
    } else {
      config.amount = Number.parseFloat(match[1]!);
      const candidateAsset = match[2]?.toUpperCase();
      if (candidateAsset && !RESERVED_KEYWORDS.has(candidateAsset)) {
        config.toAsset = candidateAsset;
      }
      const freq = FREQUENCY_MAP[match[3]?.toLowerCase() ?? ''];
      if (freq) config.frequency = freq;
    }

    matchFound = true;
    break;
  }

  if (!matchFound && /\bdca\b/i.test(trimmed)) {
    matchFound = true;
  }
  if (!matchFound) return null;

  if (!config.frequency) {
    if (/\bbi-?weekly\b/i.test(lowerInput)) config.frequency = 'bi-weekly';
    else if (/\bquarterly\b/i.test(lowerInput)) config.frequency = 'quarterly';
    else if (/\bweekly|week\b/i.test(lowerInput)) config.frequency = 'weekly';
    else if (/\bmonthly|month\b/i.test(lowerInput)) config.frequency = 'monthly';
    else config.frequency = 'daily';
  }

  if (!config.toAsset) {
    // Match uppercase tickers on the original casing so lowercase English words aren't misread as assets.
    const tickers = trimmed.match(/\b[A-Z]{2,10}\b/g);
    const candidate = tickers?.find((ticker) => !RESERVED_KEYWORDS.has(ticker));
    if (candidate) config.toAsset = candidate;
  }

  if (
    typeof config.amount === 'number' &&
    Number.isFinite(config.amount) &&
    config.amount > 0 &&
    config.toAsset
  ) {
    return config;
  }

  return null;
}
