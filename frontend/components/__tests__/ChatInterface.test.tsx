import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

vi.mock('wagmi', () => ({
  useAccount: vi.fn(() => ({
    address: '0x1234567890123456789012345678901234567890',
    isConnected: true,
  })),
}));

vi.mock('@/hooks/useErrorHandler', () => ({
  useErrorHandler: vi.fn(() => ({
    handleError: vi.fn(() => 'An error occurred'),
  })),
  ErrorType: {
    VOICE_ERROR: 'VOICE_ERROR',
    NETWORK_ERROR: 'NETWORK_ERROR',
    WALLET_ERROR: 'WALLET_ERROR',
  },
}));

vi.mock('@/hooks/useAudioRecorder', () => ({
  useAudioRecorder: vi.fn(() => ({
    isRecording: false,
    isSupported: false,
    startRecording: vi.fn(),
    stopRecording: vi.fn(),
    error: null,
  })),
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuth: vi.fn(() => ({
    user: null,
    isAuthenticated: false,
    isLoading: false,
  })),
}));

vi.mock('../SwapConfirmation', () => ({
  default: function MockSwapConfirmation() {
    return <div data-testid="swap-confirmation">Swap Confirmation</div>;
  },
}));

vi.mock('../TrustIndicators', () => ({
  default: function MockTrustIndicators() {
    return <div data-testid="trust-indicators">Trust Indicators</div>;
  },
}));

vi.mock('../IntentConfirmation', () => ({
  default: function MockIntentConfirmation() {
    return <div data-testid="intent-confirmation">Intent Confirmation</div>;
  },
}));

import ChatInterface from '../ChatInterface';

describe('ChatInterface Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders ChatInterface component with initial greeting', () => {
    render(<ChatInterface />);
    expect(screen.getByText(/Hello! I can help you swap assets, create payment links, or scout yields/i)).toBeInTheDocument();
  });

  it('renders and updates text input field', async () => {
    const user = userEvent.setup();
    render(<ChatInterface />);
    const inputElement = screen.getAllByRole('textbox')[0] as HTMLInputElement;

    await act(async () => {
      await user.type(inputElement, 'Swap 10 ETH');
    });
    expect(inputElement.value).toBe('Swap 10 ETH');

    await act(async () => {
      await user.clear(inputElement);
    });
    expect(inputElement.value).toBe('');
  });

  it('displays Telegram bot tip alongside greeting', () => {
    render(<ChatInterface />);
    expect(screen.getByText(/Hello! I can help you swap assets/i)).toBeInTheDocument();
    expect(screen.getByText(/Try our Telegram Bot/i)).toBeInTheDocument();
  });
});