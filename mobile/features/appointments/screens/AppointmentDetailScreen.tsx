import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { MeridianButton } from "../../ui/meridian/primitives";
import { MeridianScreenHeader } from "../../ui/meridian/ScreenHeader";
import { meridian } from "../../ui/meridian/tokens";
import { typography } from "../../ui/meridian/typography";
import { usePatientTimeline } from "../../patients/hooks/usePatients";
import { appointmentStatusLabel } from "../appointmentStatusLabel";
import { formatClinicalDate, formatClinicalWeekdayDate } from "../../ui/formatClinicalDate";
import { useAppointmentDetail, useCancelAppointment, useStartSessionFromAppointment } from "../hooks/useAppointments";

function formatDateTime(dateString: string): string {
  const date = new Date(dateString);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${formatClinicalWeekdayDate(date)} at ${hours}:${minutes}`;
}

// Start Session is open all day on the day of the visit.
function isTooEarlyToStart(scheduledAt: string): boolean {
  const now = new Date();
  const scheduled = new Date(scheduledAt);
  const sameDay =
    now.getFullYear() === scheduled.getFullYear() &&
    now.getMonth() === scheduled.getMonth() &&
    now.getDate() === scheduled.getDate();
  return !sameDay && scheduled.getTime() - now.getTime() > 60 * 60 * 1000;
}

export type AppointmentDetailScreenProps = {
  appointmentId: string;
  /** Left out when the calendar stays visible beside this screen. */
  onBack?: () => void;
  onStartSession: (patientId: string, sessionId: string) => void;
  /** Open this patient's unfinished note instead of starting a new session. */
  onResumeDraft?: (patientId: string, sessionId: string) => void;
  /** Open the time editor for this visit. */
  onChangeTime?: (appointmentId: string) => void;
};

export function AppointmentDetailScreen({
  appointmentId,
  onBack,
  onStartSession,
  onResumeDraft,
  onChangeTime,
}: AppointmentDetailScreenProps): React.JSX.Element {
  const detailQuery = useAppointmentDetail(appointmentId);
  const appointment = detailQuery.data;
  const startSessionMutation = useStartSessionFromAppointment();
  const timelineQuery = usePatientTimeline(appointment?.patientId ?? undefined);
  const timelineItems = [...(timelineQuery.data?.items ?? [])].sort(
    (a, b) => new Date(b.sessionDate).getTime() - new Date(a.sessionDate).getTime(),
  );
  const unfinishedNote = timelineItems.find(
    (item) => item.noteStatus === "draft" || item.noteStatus === "reopened",
  );
  const lastVisit = timelineItems.find((item) => item.noteStatus === "finalized");
  const lastVisitSnippet = (lastVisit?.finalNotePreview ?? "")
    .replace(/^\s*subjective:?/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  const cancelMutation = useCancelAppointment();
  const [isConfirmingCancel, setIsConfirmingCancel] = useState(false);
  const [cancelError, setCancelError] = useState("");

  const isUpcoming = appointment?.status === "upcoming";
  const startDisabled = appointment ? isTooEarlyToStart(appointment.scheduledAt) : false;
  const startUnavailableReason = startDisabled
    ? "Start Session becomes available on the day of this visit."
    : undefined;

  async function handleStartSession(): Promise<void> {
    if (!appointment || startDisabled) {
      return;
    }

    const result = await startSessionMutation.mutateAsync({
      appointmentId: appointment.id,
      input: { sessionType: appointment.notes ?? "Follow-up" },
    });

    onStartSession(result.patientId, result.sessionId);
  }

  async function handleCancelAppointment(): Promise<void> {
    if (!appointment || cancelMutation.isPending) {
      return;
    }

    setCancelError("");
    try {
      await cancelMutation.mutateAsync(appointment.id);
    } catch {
      setCancelError("Could not cancel. Check your connection and try again.");
      return;
    }
    setIsConfirmingCancel(false);
    await detailQuery.refetch();
  }

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <MeridianScreenHeader
          title="Appointment"
          subtitle="Review this visit before you start the session."
          {...(onBack ? { onBack, backTestID: "appointment-detail-back-button" } : {})}
        />
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {appointment ? (
          <View style={styles.detailCard}>
            <Text style={styles.patientName}>{appointment.patientName}</Text>

            <View style={styles.metaRow}>
              <Text style={styles.metaLabel}>Date and time</Text>
              <Text style={styles.metaValue}>{formatDateTime(appointment.scheduledAt)}</Text>
            </View>

            <View style={styles.metaRow}>
              <Text style={styles.metaLabel}>Duration</Text>
              <Text style={styles.metaValue}>{`${appointment.durationMinutes} min`}</Text>
            </View>

            <View style={styles.metaRow}>
              <Text style={styles.metaLabel}>Status</Text>
              <View
                style={[
                  styles.statusPill,
                  styles[`pill_${appointment.status}`],
                ]}
              >
                <Text style={styles.statusPillText}>{appointmentStatusLabel(appointment.status, appointment.scheduledAt)}</Text>
              </View>
            </View>

            {lastVisit ? (
              <View style={styles.lastVisitBlock} testID="appointment-detail-last-visit">
                <Text style={styles.metaLabel}>Last visit</Text>
                <Text style={styles.metaValue} numberOfLines={2}>
                  {`${formatClinicalDate(lastVisit.sessionDate) ?? ""}${lastVisitSnippet ? `: ${lastVisitSnippet}` : ""}`}
                </Text>
              </View>
            ) : null}
          </View>
        ) : (
          <Text style={styles.loadingText}>Loading appointment...</Text>
        )}

        {unfinishedNote && onResumeDraft && appointment?.patientId ? (
          <MeridianButton
            label="Resume draft"
            variant="primary"
            onPress={() => onResumeDraft(appointment.patientId as string, unfinishedNote.id)}
            testID="appointment-detail-resume-draft-button"
          />
        ) : null}

        {isUpcoming && (
          <View style={styles.startSessionAction}>
            <MeridianButton
              label="Start Session"
              variant={unfinishedNote ? "secondary" : "primary"}
              accessibilityLabel="Start session"
              {...(startUnavailableReason ? { accessibilityHint: startUnavailableReason } : {})}
              disabled={startDisabled}
              onPress={() => void handleStartSession()}
              testID="appointment-detail-start-session-button"
            />
            {startUnavailableReason && (
              <Text style={styles.startSessionUnavailableReason}>
                {startUnavailableReason}
              </Text>
            )}
          </View>
        )}

        {isUpcoming && onChangeTime ? (
          <MeridianButton
            label="Change time"
            variant="secondary"
            onPress={() => onChangeTime(appointmentId)}
            testID="appointment-detail-change-time-button"
          />
        ) : null}

        {isUpcoming && (
          isConfirmingCancel ? (
            <View style={styles.cancelConfirmation}>
              <Text style={styles.cancelConfirmationText}>
                Cancel this appointment?
              </Text>
              {cancelError ? (
                <Text style={styles.cancelErrorText} accessibilityLiveRegion="polite" testID="appointment-detail-cancel-error">
                  {cancelError}
                </Text>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Confirm cancellation"
                testID="appointment-detail-confirm-cancel-button"
                disabled={cancelMutation.isPending}
                onPress={() => void handleCancelAppointment()}
                style={({ pressed }) => [
                  styles.cancelButton,
                  (pressed || cancelMutation.isPending) && styles.pressed,
                ]}
              >
                <Text style={styles.cancelButtonText}>
                  {cancelMutation.isPending ? "Cancelling..." : "Yes, Cancel Appointment"}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Keep appointment"
                testID="appointment-detail-keep-appointment-button"
                disabled={cancelMutation.isPending}
                onPress={() => setIsConfirmingCancel(false)}
                style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              >
                <Text style={styles.secondaryButtonText}>Keep Appointment</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel appointment"
              testID="appointment-detail-cancel-button"
              disabled={cancelMutation.isPending}
              onPress={() => setIsConfirmingCancel(true)}
              style={({ pressed }) => [
                styles.cancelButton,
                (pressed || cancelMutation.isPending) && styles.pressed,
              ]}
            >
              <Text style={styles.cancelButtonText}>Cancel Appointment</Text>
            </Pressable>
          )
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: meridian.color.background,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: meridian.spacing.lg,
    paddingTop: meridian.spacing.lg,
    paddingBottom: meridian.spacing.md,
    backgroundColor: meridian.color.surface,
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    ...typography.heading,
  },
  pressed: {
    opacity: 0.8,
  },
  content: {
    padding: meridian.spacing.lg,
    gap: meridian.spacing.md,
    paddingBottom: 120,
  },
  startSessionAction: {
    gap: meridian.spacing.xs,
  },
  cancelErrorText: {
    ...typography.body,
    color: meridian.color.destructive,
  },
  startSessionUnavailableReason: {
    ...typography.body,
    color: meridian.color.textSubtle,
  },
  detailCard: {
    backgroundColor: meridian.color.surface,
    borderRadius: meridian.radius.card,
    padding: meridian.spacing.lg,
    gap: meridian.spacing.md,
    ...meridian.shadow.card,
  },
  patientName: {
    ...typography.heading,
    fontSize: 20,
    color: meridian.color.text,
  },
  metaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  lastVisitBlock: {
    gap: meridian.spacing.xs,
  },
  metaLabel: {
    ...typography.label,
    color: meridian.color.textSubtle,
  },
  metaValue: {
    ...typography.body,
    color: meridian.color.text,
    fontWeight: "600",
  },
  statusPill: {
    paddingHorizontal: meridian.spacing.sm,
    paddingVertical: meridian.spacing.xs,
    borderRadius: meridian.radius.chip,
  },
  statusPillText: {
    ...typography.label,
    color: meridian.color.surface,
    fontSize: 11,
    textTransform: "capitalize",
  },
  pill_upcoming: {
    backgroundColor: meridian.color.primary,
  },
  pill_completed: {
    backgroundColor: meridian.color.success,
  },
  pill_cancelled: {
    backgroundColor: meridian.color.textSubtle,
  },
  pill_missed: {
    backgroundColor: meridian.color.textSubtle,
  },
  loadingText: {
    ...typography.body,
    color: meridian.color.textSubtle,
    textAlign: "center",
  },
  cancelConfirmation: {
    gap: meridian.spacing.sm,
    alignItems: "center",
  },
  cancelConfirmationText: {
    ...typography.body,
    color: meridian.color.text,
    textAlign: "center",
  },
  cancelButton: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: meridian.touchTarget.hit,
    paddingVertical: meridian.spacing.md,
  },
  cancelButtonText: {
    ...typography.label,
    color: meridian.color.destructive,
  },
  secondaryButton: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: meridian.touchTarget.hit,
    paddingVertical: meridian.spacing.sm,
  },
  secondaryButtonText: {
    ...typography.label,
    color: meridian.color.primary,
  },
});
