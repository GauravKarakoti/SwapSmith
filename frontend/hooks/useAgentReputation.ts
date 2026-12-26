import useSWR from 'swr';

export interface AgentReputation {
  score: number;
  totalSwaps: number;
  successfulSwaps: number;
  label: string;
}

const fetcher = async (url: string): Promise<AgentReputation> => {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to load agent reputation (${res.status})`);
  }
  const json = await res.json();
  return json.data;
};

export function useAgentReputation() {
  const { data, error, isLoading, mutate } = useSWR<AgentReputation>(
    '/api/agent/reputation',
    fetcher,
    {
      refreshInterval: 60000,
      revalidateOnFocus: false,
    }
  );

  return {
    reputation: data,
    isLoading,
    isError: Boolean(error),
    error,
    refresh: mutate,
  };
}
