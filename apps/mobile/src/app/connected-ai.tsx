import { router } from 'expo-router';
import { Bot, Share2, Users } from 'lucide-react-native';
import { RefreshControl, ScrollView, Share, Switch, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/app-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { dialog } from '@/components/ui/dialog';
import { Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  accessLabel,
  type AiConnection,
  appsLabel,
  connectGuides,
  daysUntilRevoke,
  herdAccessLine,
  mcpUrlFor,
  ownScopeLine,
  planIncludesAi,
  relativeTime,
  shortDate,
  usageLabel,
} from '@/lib/connected-ai';
import {
  useAiConnections,
  useAiSharing,
  useHerdAiAccess,
  useRevokeAiConnection,
  useSetAiSharing,
} from '@/lib/connected-ai-queries';
import { useHerd, usePlan } from '@/lib/queries';
import { useSession } from '@/lib/session';
import { supabaseUrl } from '@/lib/supabase';

/**
 * Settings → Connected AI (issue #87): what's connected where. My own AI apps
 * (and what they can read), herd mates' AI apps that can read what I share
 * with the herd (with my opt-out right there), and how to add one.
 */
export default function ConnectedAiScreen() {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const { session } = useSession();
  const userId = session?.user.id;
  const { data: plan } = usePlan(userId);
  const { data: herd } = useHerd();
  const { data: connections = [], isLoading, isRefetching, refetch } = useAiConnections(userId);
  const { data: sharing = true } = useAiSharing(userId);
  const setSharing = useSetAiSharing(userId);
  const revoke = useRevokeAiConnection(userId);
  const url = mcpUrlFor(supabaseUrl);
  const entitled = planIncludesAi(plan?.plan);
  const inHerd = (herd?.members.length ?? 0) > 1;
  const herdAccess = useHerdAiAccess(userId, inHerd);
  const herdAi = herdAccess.data ?? [];
  const now = new Date();
  const onRefresh = () => {
    void refetch();
    if (inHerd) void herdAccess.refetch();
  };

  const confirmRevoke = (c: AiConnection) =>
    dialog.alert(`Disconnect ${c.display_name}?`, 'It loses access to your Tusky data right away. You can connect it again later.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Disconnect',
        style: 'destructive',
        onPress: () => revoke.mutate(c.id, { onError: (e: Error) => dialog.alert('Could not disconnect', e.message) }),
      },
    ]);

  const onSharing = (on: boolean) => {
    if (on) {
      setSharing.mutate(true, { onError: () => dialog.alert('Could not save', 'Check your connection and try again.') });
      return;
    }
    dialog.alert(
      'Keep my accounts out of herd AIs?',
      "Herd mates' connected AIs will stop seeing the accounts you share with the herd. The Tusky app still shows them to your herd as before.",
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Turn off', onPress: () => setSharing.mutate(false, { onError: () => dialog.alert('Could not save', 'Check your connection and try again.') }) },
      ],
    );
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg }}
      refreshControl={<RefreshControl refreshing={isRefetching || herdAccess.isRefetching} onRefresh={onRefresh} />}
      contentContainerStyle={{ ...Layout.column, padding: Spacing.md, gap: Spacing.md, paddingBottom: insets.bottom + Spacing.xl }}>
      <AppText variant="caption" tone="dim">
        Ask Claude, ChatGPT, Grok or Gemini about your money. Connected AIs can read your accounts, balances, transactions,
        budgets and bills. They can&apos;t move money or change anything. Herd mates&apos; private accounts are never shared.
      </AppText>

      {!entitled && plan ? (
        <Card style={{ gap: Spacing.sm }}>
          <AppText variant="section">AI connectors come with Tusk and Tusk Herd</AppText>
          <AppText variant="caption" tone="dim">
            {connections.length
              ? 'Your connected AIs are paused. Upgrade within 30 days to keep them; after that they are disconnected.'
              : 'Upgrade to connect an AI app to Tusky.'}
          </AppText>
          <Button title="See plans" onPress={() => router.push('/paywall')} />
        </Card>
      ) : null}

      <Card style={{ gap: Spacing.sm }}>
        <AppText variant="section" tone="dim">
          Your AI apps
        </AppText>
        <AppText variant="caption" tone="dim">
          {ownScopeLine(inHerd)}
        </AppText>
        {isLoading ? (
          <AppText variant="caption" tone="dim">
            Loading…
          </AppText>
        ) : connections.length === 0 ? (
          <AppText variant="caption" tone="dim">
            No AI apps are connected.
          </AppText>
        ) : (
          connections.map((c) => {
            const left = daysUntilRevoke(c.entitlement_lapsed_at, now);
            return (
              <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xs }}>
                <Bot size={20} color={colors.brand} strokeWidth={1.75} />
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText variant="label">{c.display_name}</AppText>
                  <AppText variant="caption" tone="dim">
                    {accessLabel(c.scopes)} · Connected {shortDate(c.created_at)}
                  </AppText>
                  <AppText variant="caption" tone="dim">
                    Last used {relativeTime(c.last_used_at, now).toLowerCase()} · {usageLabel(c.calls_30d)}
                  </AppText>
                  {left !== null ? (
                    <AppText variant="caption" tone="negative">
                      Paused: your plan doesn&apos;t include AI. Disconnects in {left} {left === 1 ? 'day' : 'days'}.
                    </AppText>
                  ) : null}
                </View>
                <Button title="Disconnect" variant="ghost" onPress={() => confirmRevoke(c)} />
              </View>
            );
          })
        )}
      </Card>

      {inHerd ? (
        <Card style={{ gap: Spacing.sm }}>
          <AppText variant="section" tone="dim">
            Herd AI access
          </AppText>
          <AppText variant="caption" tone="dim">
            Herd mates&apos; AI apps that can read the accounts you share with the herd. Your private accounts are never
            included.
          </AppText>
          {herdAccess.isLoading ? (
            <AppText variant="caption" tone="dim">
              Loading…
            </AppText>
          ) : herdAccess.isError ? (
            <AppText variant="caption" tone="dim">
              Couldn&apos;t load your herd&apos;s AI apps. Pull to refresh.
            </AppText>
          ) : herdAi.length === 0 ? (
            <AppText variant="caption" tone="dim">
              No herd mates have connected an AI app.
            </AppText>
          ) : (
            herdAi.map((h, i) => (
              <View key={`${h.member_name}-${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xs }}>
                <Users size={20} color={colors.brand} strokeWidth={1.75} />
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText variant="label">
                    {h.member_name}: {appsLabel(h.apps)}
                  </AppText>
                  <AppText variant="caption" tone="dim">
                    Connected {shortDate(h.first_connected_at)} · Last used {relativeTime(h.last_used_at, now).toLowerCase()}
                  </AppText>
                  <AppText variant="caption" tone="dim">
                    {herdAccessLine(sharing)}
                  </AppText>
                </View>
              </View>
            ))
          )}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingTop: Spacing.xs }}>
            <View style={{ flex: 1 }}>
              <AppText variant="label">Let herd mates&apos; AIs see my shared accounts</AppText>
              <AppText variant="caption" tone="dim">
                When on, an AI a herd mate connects can read the accounts you share with the herd, just like they can in Tusky.
                Turning it off keeps your accounts out of every herd mate&apos;s AI.
              </AppText>
            </View>
            <Switch
              value={sharing}
              onValueChange={onSharing}
              disabled={setSharing.isPending}
              accessibilityLabel="Let herd mates' AIs see my shared accounts"
            />
          </View>
        </Card>
      ) : null}

      <Card style={{ gap: Spacing.sm }}>
        <AppText variant="section" tone="dim">
          Connect an AI app
        </AppText>
        <AppText variant="caption" tone="dim">
          Tusky URL
        </AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.sm }}>
          <AppText variant="label" selectable style={{ flex: 1 }}>
            {url}
          </AppText>
          <Button
            title="Share"
            variant="secondary"
            accessibilityLabel="Share the Tusky URL"
            onPress={() => Share.share({ message: url })}
          />
        </View>
        {connectGuides().map((g) => (
          <View key={g.app} style={{ gap: 2, paddingTop: Spacing.xs }}>
            <AppText variant="label">{g.app}</AppText>
            {g.steps.map((s, i) => (
              <AppText key={i} variant="caption" tone="dim">
                {i + 1}. {s}
              </AppText>
            ))}
          </View>
        ))}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, paddingTop: Spacing.xs }}>
          <Share2 size={14} color={colors.textDim} strokeWidth={1.75} />
          <AppText variant="caption" tone="dim" style={{ flex: 1 }}>
            You&apos;ll get a notification whenever a new AI connects. AI answers can be wrong and aren&apos;t financial advice.
          </AppText>
        </View>
      </Card>
    </ScrollView>
  );
}
