import { RateLimitError } from '../services/sideshift-client';

describe('RateLimitError', () => {
  it('creates error with retry-after duration', () => {
    const error = new RateLimitError(120);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('RateLimitError');
    expect(error.retryAfter).toBe(120);
    expect(error.message).toBe('SideShift API rate limit exceeded. Retry after 120 seconds.');
  });

  it('maintains proper stack trace', () => {
    const error = new RateLimitError(60);

    expect(error.stack).toBeDefined();
    expect(error.stack).toContain('RateLimitError');
  });

  it('handles different retry-after durations and defaults', () => {
    expect(new RateLimitError(30).retryAfter).toBe(30);
    expect(new RateLimitError(300).retryAfter).toBe(300);
    expect(new RateLimitError(60).retryAfter).toBe(60);
  });
});