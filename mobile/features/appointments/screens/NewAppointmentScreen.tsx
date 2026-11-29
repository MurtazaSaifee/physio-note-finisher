import React, { useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import {
  MeridianButton,
  MeridianEmptyState,
  MeridianInput,
} from "../../ui/meridian/primitives";
import { MeridianScreenHeader } from "../../ui/meridian/ScreenHeader";
import { meridian } from "../../ui/meridian/tokens";
import { typography } from "../../ui/meridian/typography";
import { usePatientList } from "../../patients/hooks/usePatients";
import { formatClinicalDate } from "../../ui/formatClinicalDate";
import { useCreateAppointment } from "../hooks/useAppointments";
import { DurationChips } from "../ui/DurationChips";
import {
  WhenPicker,
  formatDateInputValue,
  formatScheduledAtValue,
  formatTimeInputValue,
  nextQuarterHour,
} from "../ui/WhenPicker";

function patientDisambiguator(patient: {
  dateOfBirth?: string | null;
  phone?: string | null;
}): string | null {
  const born = formatClinicalDate(patient.dateOfBirth);
  if (born) {
    return `Born ${born}`;
  }
  const digits = patient.phone?.replace(/\D/g, "") ?? "";
  return digits.length >= 4 ? `Phone ending ${digits.slice(-4)}` : null;
}

export type NewAppointmentScreenProps = {
  onBack: () => void;
  onCreated: (appointmentId: string, scheduledAt: string) => void;
  prefillPatientId?: string | undefined;
  prefillPatientName?: string;
  prefillScheduledAt?: string;
};

export function NewAppointmentScreen({
  onBack,
  onCreated,
  prefillPatientId,
  prefillPatientName,
  prefillScheduledAt,
}: NewAppointmentScreenProps): React.JSX.Element {
  const hasPrefillPatient = Boolean(prefillPatientId);
  const [patientSearch, setPatientSearch] = useState("");
  const patientListQuery = usePatientList(
    hasPrefillPatient ? {} : { query: patientSearch },
  );
  const createMutation = useCreateAppointment();
  const initialDateRef = useRef<Date | null>(null);
  if (initialDateRef.current === null) {
    initialDateRef.current = prefillScheduledAt
      ? new Date(prefillScheduledAt)
      : nextQuarterHour(new Date());
  }

  const [selectedPatientId, setSelectedPatientId] = useState<string>(prefillPatientId ?? "");
  const [selectedPatientName, setSelectedPatientName] = useState(prefillPatientName ?? "");
  const [dateValue, setDateValue] = useState<string>(() =>
    formatDateInputValue(initialDateRef.current ?? new Date()),
  );
  const [timeValue, setTimeValue] = useState<string>(() =>
    formatTimeInputValue(initialDateRef.current ?? new Date()),
  );
  const [durationMinutes, setDurationMinutes] = useState<number>(45);
  const [notes, setNotes] = useState<string>("");

  const patients = patientListQuery.data?.items ?? [];
  const selectedPatient = useMemo(
    () =>
      selectedPatientId
        ? patients.find((patient) => patient.id === selectedPatientId) ?? null
        : null,
    [patients, selectedPatientId],
  );
  const selectedPatientDisplayName =
    selectedPatientName || selectedPatient?.fullName || prefillPatientName || "";
  const matchingPatients =
    selectedPatientId || patientSearch.trim().length === 0 ? [] : patients.slice(0, 5);
  const missingAppointmentRequirements = [
    !selectedPatientId ? "select a patient" : null,
    !dateValue ? "choose a date" : null,
    !timeValue ? "choose a time" : null,
  ].filter((requirement): requirement is string => Boolean(requirement));
  const appointmentRequirementSummary = missingAppointmentRequirements.join(" and ");
  const createAppointmentGuidance = appointmentRequirementSummary
    ? `${appointmentRequirementSummary.charAt(0).toUpperCase()}${appointmentRequirementSummary.slice(1)} to create an appointment.`
    : null;

  const handlePatientSelect = (patient: { id: string; fullName: string }) => {
    setSelectedPatientId(patient.id);
    setSelectedPatientName(patient.fullName);
    setPatientSearch("");
  };

  const handlePatientChange = () => {
    setSelectedPatientId("");
    setSelectedPatientName("");
  };

  const handleCreate = async () => {
    if (!selectedPatientId) return;

    const scheduledAt = formatScheduledAtValue(dateValue, timeValue);
    if (!scheduledAt) return;

    const appointment = await createMutation.mutateAsync({
      patientId: selectedPatientId,
      patientNameSnapshot: selectedPatientDisplayName || undefined,
      scheduledAt,
      durationMinutes,
      notes: notes || null,
    });

    onCreated(appointment.id, scheduledAt);
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <MeridianScreenHeader
          title="New Appointment"
          subtitle="Schedule the visit and link it to the right patient."
          onBack={onBack}
          backTestID="new-appointment-back-button"
          variant="task"
        />
      </View>

      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Patient</Text>

          {!hasPrefillPatient && !selectedPatientId ? (
            <View style={styles.patientSearchBlock}>
              <MeridianInput
                value={patientSearch}
                onChangeText={setPatientSearch}
                placeholder="Search patient by name"
                testID="new-appointment-patient-search-input"
              />

              {patientSearch.trim().length > 0 ? (
                <View style={styles.patientResults}>
                  {patientListQuery.isLoading ? (
                    <View
                      style={styles.patientEmptyState}
                      testID="new-appointment-patient-loading-state"
                    >
                      <Text style={styles.patientEmptyText}>Searching patients...</Text>
                    </View>
                  ) : patientListQuery.isError ? (
                    <MeridianEmptyState
                      title="We couldn't search patients."
                      message="Check your connection and try again."
                      testID="new-appointment-patient-error-state"
                      action={(
                        <MeridianButton
                          label="Try again"
                          variant="secondary"
                          onPress={() => {
                            void patientListQuery.refetch();
                          }}
                          testID="new-appointment-patient-retry-button"
                        />
                      )}
                    />
                  ) : matchingPatients.length > 0 ? (
                    matchingPatients.map((patient, index) => (
                      <Pressable
                        key={patient.id}
                        accessibilityRole="button"
                        accessibilityLabel={`Select ${patient.fullName}`}
                        testID={`new-appointment-patient-${index}-card`}
                        onPress={() => handlePatientSelect(patient)}
                        style={({ pressed }) => [styles.patientRow, pressed && styles.pressed]}
                      >
                        <Text style={styles.patientRowText}>{patient.fullName}</Text>
                        {patientDisambiguator(patient) ? (
                          <Text style={styles.patientRowMeta}>{patientDisambiguator(patient)}</Text>
                        ) : null}
                      </Pressable>
                    ))
                  ) : (
                    <View
                      style={styles.patientEmptyState}
                      testID="new-appointment-patient-empty-state"
                    >
                      <Text style={styles.patientEmptyText}>No matching patients</Text>
                    </View>
                  )}
                </View>
              ) : null}
            </View>
          ) : null}

          {selectedPatientId ? (
            <View
              style={styles.selectedPatientCard}
              testID="new-appointment-selected-patient-card"
            >
              <View style={styles.selectedPatientCopy}>
                <Text style={styles.selectedPatientLabel}>Selected patient</Text>
                <Text style={styles.selectedPatientName}>
                  {selectedPatientDisplayName || "Patient selected"}
                </Text>
              </View>
              {!hasPrefillPatient ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Change patient"
                  testID="new-appointment-change-patient-button"
                  onPress={handlePatientChange}
                  style={({ pressed }) => [styles.changePatientButton, pressed && styles.pressed]}
                >
                  <Text style={styles.changePatientText}>Change</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>

        <WhenPicker
          dateValue={dateValue}
          timeValue={timeValue}
          onDateChange={setDateValue}
          onTimeChange={setTimeValue}
          testIDPrefix="new-appointment"
        />

        <DurationChips
          value={durationMinutes}
          onChange={setDurationMinutes}
          testIDPrefix="new-appointment"
        />

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Notes</Text>
          <MeridianInput
            value={notes}
            onChangeText={setNotes}
            placeholder="Optional notes"
            multiline
            numberOfLines={3}
            style={styles.notesInput}
            testID="new-appointment-notes-input"
          />
        </View>

        {createAppointmentGuidance ? (
          <Text testID="new-appointment-create-guidance" style={styles.actionGuidance}>
            {createAppointmentGuidance}
          </Text>
        ) : null}
        {createMutation.isError ? (
          <Text testID="new-appointment-create-error" style={styles.actionError}>
            We couldn't create the appointment. Check your connection and try again.
          </Text>
        ) : null}
        <MeridianButton
          label="Create Appointment"
          disabled={!selectedPatientId || createMutation.isPending}
          onPress={handleCreate}
          testID="new-appointment-create-button"
        />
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
  title: {
    ...typography.heading,
  },
  pressed: {
    opacity: 0.8,
  },
  form: {
    padding: meridian.spacing.lg,
    gap: meridian.spacing.md,
    paddingBottom: 120,
  },
  section: {
    gap: meridian.spacing.xs,
  },
  sectionLabel: {
    ...typography.label,
    color: meridian.color.text,
  },
  patientSearchBlock: {
    gap: meridian.spacing.xs,
  },
  patientResults: {
    gap: meridian.spacing.xs,
  },
  patientRow: {
    padding: meridian.spacing.md,
    borderRadius: meridian.radius.control,
    backgroundColor: meridian.color.surface,
    borderWidth: 1,
    borderColor: meridian.color.border,
  },
  patientRowMeta: {
    ...typography.label,
    color: meridian.color.textSubtle,
  },
  patientRowText: {
    ...typography.body,
    color: meridian.color.text,
  },
  patientEmptyState: {
    padding: meridian.spacing.md,
    borderRadius: meridian.radius.control,
    backgroundColor: meridian.color.surface,
    borderWidth: 1,
    borderColor: meridian.color.border,
  },
  patientEmptyText: {
    ...typography.body,
    color: meridian.color.textSubtle,
  },
  selectedPatientCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: meridian.spacing.md,
    padding: meridian.spacing.md,
    borderRadius: meridian.radius.control,
    backgroundColor: meridian.color.primarySoft,
    borderWidth: 1,
    borderColor: meridian.color.primary,
  },
  selectedPatientCopy: {
    flex: 1,
    gap: 4,
  },
  selectedPatientLabel: {
    ...typography.label,
    color: meridian.color.primary,
    letterSpacing: 0.6,
  },
  selectedPatientName: {
    ...typography.body,
    color: meridian.color.text,
    fontWeight: "600",
  },
  changePatientButton: {
    paddingHorizontal: meridian.spacing.sm,
    paddingVertical: 6,
    borderRadius: meridian.radius.chip,
    backgroundColor: meridian.color.surface,
  },
  changePatientText: {
    ...typography.label,
    color: meridian.color.primary,
  },
  notesInput: {
    minHeight: 80,
    textAlignVertical: "top",
  },
  actionGuidance: {
    ...typography.label,
    color: meridian.color.textSubtle,
    marginBottom: meridian.spacing.md,
  },
  actionError: {
    ...typography.label,
    color: meridian.color.destructive,
    marginBottom: meridian.spacing.md,
  },
});
