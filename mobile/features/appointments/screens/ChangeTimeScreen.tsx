import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { MeridianButton } from "../../ui/meridian/primitives";
import { MeridianScreenHeader } from "../../ui/meridian/ScreenHeader";
import { meridian } from "../../ui/meridian/tokens";
import { typography } from "../../ui/meridian/typography";
import { useAppointmentDetail, useUpdateAppointment } from "../hooks/useAppointments";
import { DurationChips } from "../ui/DurationChips";
import {
  WhenPicker,
  formatDateInputValue,
  formatScheduledAtValue,
  formatTimeInputValue,
} from "../ui/WhenPicker";

export type ChangeTimeScreenProps = {
  appointmentId: string;
  onBack: () => void;
  onSaved: (scheduledAt: string) => void;
};

export function ChangeTimeScreen({
  appointmentId,
  onBack,
  onSaved,
}: ChangeTimeScreenProps): React.JSX.Element {
  const detail = useAppointmentDetail(appointmentId);
  const updateMutation = useUpdateAppointment();
  const [edited, setEdited] = useState<{ date?: string; time?: string; duration?: number }>({});
  const appointment = detail.data;
  const current = appointment ? new Date(appointment.scheduledAt) : null;
  const dateValue = edited.date ?? (current ? formatDateInputValue(current) : "");
  const timeValue = edited.time ?? (current ? formatTimeInputValue(current) : "");
  const durationMinutes = edited.duration ?? appointment?.durationMinutes ?? 45;
  const scheduledAt = formatScheduledAtValue(dateValue, timeValue);

  const handleSave = async () => {
    if (!scheduledAt) return;
    try {
      await updateMutation.mutateAsync({
        appointmentId,
        input: {
          scheduledAt,
          ...(durationMinutes !== appointment?.durationMinutes ? { durationMinutes } : {}),
        },
      });
      onSaved(scheduledAt);
    } catch {
      // The error line below tells the physio; a network failure is also queued.
    }
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <MeridianScreenHeader
          title="Change time"
          subtitle={appointment ? appointment.patientName : "Pick a new day and time."}
          onBack={onBack}
          backTestID="change-time-back-button"
          variant="task"
        />
      </View>
      <ScrollView contentContainerStyle={styles.form}>
        {appointment ? (
          <>
            <WhenPicker
              dateValue={dateValue}
              timeValue={timeValue}
              onDateChange={(date) => setEdited((previous) => ({ ...previous, date }))}
              onTimeChange={(time) => setEdited((previous) => ({ ...previous, time }))}
              testIDPrefix="change-time"
            />
            <DurationChips
              value={durationMinutes}
              onChange={(duration) => setEdited((previous) => ({ ...previous, duration }))}
              testIDPrefix="change-time"
            />
          </>
        ) : (
          <Text style={styles.note}>Loading appointment...</Text>
        )}
        {updateMutation.isError ? (
          <Text style={styles.error} accessibilityLiveRegion="polite" testID="change-time-error">
            We couldn't save the new time. Check your connection and try again.
          </Text>
        ) : null}
        <MeridianButton
          label="Save new time"
          disabled={!appointment || !scheduledAt || updateMutation.isPending}
          onPress={() => void handleSave()}
          testID="change-time-save-button"
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: meridian.color.background },
  header: {
    paddingHorizontal: meridian.spacing.lg,
    paddingTop: meridian.spacing.lg,
    paddingBottom: meridian.spacing.md,
    backgroundColor: meridian.color.surface,
  },
  form: { padding: meridian.spacing.lg, gap: meridian.spacing.md, paddingBottom: 120 },
  note: { ...typography.body, color: meridian.color.textSubtle },
  error: { ...typography.label, color: meridian.color.destructive },
});
