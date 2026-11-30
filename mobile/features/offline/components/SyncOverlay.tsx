import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { meridian } from "../../ui/meridian/tokens";
import { typography } from "../../ui/meridian/typography";
import type { SyncState } from "../../../../shared/contracts/offline";

export type SyncOverlayProps = {
  syncState: SyncState;
  isOnline?: boolean;
  /** Changes that just reached the server; shown briefly as "sent". */
  sentCount?: number;
  onRetry?: () => void;
};

function plural(count: number): string {
  return count === 1 ? "1 change" : `${count} changes`;
}

// A thin bar in the page flow, never a panel over the content.
export function SyncOverlay({
  syncState,
  isOnline = true,
  sentCount = 0,
  onRetry,
}: SyncOverlayProps): React.JSX.Element | null {
  const pending = syncState.pendingCount;
  let message: string | null = null;
  let canRetry = false;

  if (syncState.status === "syncing") {
    message = `Sending ${plural(syncState.totalItems ?? pending)}...`;
  } else if (pending > 0 && !isOnline) {
    message = `${plural(pending)} saved on this phone. Will send when you are back online.`;
  } else if (pending > 0) {
    message = `Waiting to send. ${plural(pending)} saved on this phone.`;
    canRetry = true;
  } else if (sentCount > 0) {
    message = sentCount === 1 ? "1 change sent" : `${sentCount} changes sent`;
  }

  if (!message) {
    return null;
  }

  return (
    <View style={styles.bar} accessibilityLiveRegion="polite" testID="sync-status-bar">
      <Text style={styles.text}>{message}</Text>
      {canRetry && onRetry ? (
        <Pressable
          accessibilityRole="button"
          onPress={onRetry}
          style={styles.retry}
          testID="sync-bar-retry-button"
        >
          <Text style={styles.retryText}>Try now</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: meridian.spacing.md,
    paddingHorizontal: meridian.spacing.lg,
    paddingVertical: meridian.spacing.sm,
    backgroundColor: meridian.color.surfaceMuted,
  },
  text: {
    ...typography.body,
    flex: 1,
    color: meridian.color.text,
  },
  retry: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: meridian.spacing.sm,
  },
  retryText: {
    ...typography.label,
    color: meridian.color.primary,
  },
});
