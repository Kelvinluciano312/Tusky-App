import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { AiConnection, HerdAiAccess } from '@/lib/connected-ai';
import { supabase } from '@/lib/supabase';

export function useAiConnections(userId: string | undefined) {
  return useQuery({
    queryKey: ['ai-connections', userId],
    enabled: !!userId,
    queryFn: async (): Promise<AiConnection[]> => {
      const { data, error } = await supabase.rpc('my_ai_connections');
      if (error) throw error;
      return ((data ?? []) as AiConnection[]).map((c) => ({ ...c, calls_30d: Number(c.calls_30d ?? 0) }));
    },
  });
}

export function useRevokeAiConnection(userId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await supabase.rpc('revoke_my_ai_connection', { p_id: id });
      if (error) throw error;
      return data === true;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['ai-connections', userId] }),
  });
}

export function useAiSharing(userId: string | undefined) {
  return useQuery({
    queryKey: ['ai-sharing', userId],
    enabled: !!userId,
    queryFn: async (): Promise<boolean> => {
      const { data, error } = await supabase.rpc('my_ai_sharing');
      if (error) throw error;
      return data !== false;
    },
  });
}

export function useSetAiSharing(userId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (on: boolean) => {
      const { error } = await supabase.rpc('set_share_with_herd_ai', { p_on: on });
      if (error) throw error;
      return on;
    },
    onMutate: async (on) => {
      await qc.cancelQueries({ queryKey: ['ai-sharing', userId] });
      const prev = qc.getQueryData<boolean>(['ai-sharing', userId]);
      qc.setQueryData(['ai-sharing', userId], on);
      return { prev };
    },
    onError: (_e, _on, ctx) => qc.setQueryData(['ai-sharing', userId], ctx?.prev),
    onSettled: () => qc.invalidateQueries({ queryKey: ['ai-sharing', userId] }),
  });
}

/** Herd mates whose live AI apps can read accounts I share: names, apps and dates only. */
export function useHerdAiAccess(userId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['herd-ai-access', userId],
    enabled: !!userId && enabled,
    queryFn: async (): Promise<HerdAiAccess[]> => {
      const { data, error } = await supabase.rpc('herd_ai_access');
      if (error) throw error;
      return ((data ?? []) as HerdAiAccess[]).map((r) => ({ ...r, apps: r.apps ?? [] }));
    },
  });
}
