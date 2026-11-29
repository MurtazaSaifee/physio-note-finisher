import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ChevronRight } from "lucide-react-native";

import { useManualNote } from "../../notes/hooks/useNotes";
import { meridian } from "../../ui/meridian/tokens";
import { typography } from "../../ui/meridian/typography";
import { usePatientProfile } from "../hooks/usePatients";

/** The last patient or unfinished note the physio had open in this app session. Kept in memory by the app. */
export type ResumeTarget = { patientId: string; sessionId?: string };

type ContinueCardProps = {
  resume: ResumeTarget;
  onOpenPatient: (patientId: string) => void;
  onOpenNote: (patientId: string, sessionId: string) => void;
};

export function ContinueCard({
  resume,
  onOpenPatient,
  onOpenNote,
}: ContinueCardProps): React.JSX.Element | null {
  const profile = usePatientProfile(resume.patientId);
  const note = useManualNote(resume.patientId, resume.sessionId ?? "");
  const name = profile.data?.fullName;
  const isNote = Boolean(resume.sessionId);

  if (!name || (isNote && (!note.data || note.data.noteStatus === "finalized"))) {
    return null;
  }

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionLabel}>
        Continue where you left off
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${isNote ? "note in progress" : "patient profile"}`}
        testID="patient-list-continue-card"
        onPress={() =>
          resume.sessionId
            ? onOpenNote(resume.patientId, resume.sessionId)
            : onOpenPatient(resume.patientId)
        }
        style={({ pressed }) => [styles.card, pressed && styles.pressed]}
      >
        <View style={styles.copy}>
          <Text style={styles.label}>{isNote ? "Note in progress" : "Patient profile"}</Text>
          <Text style={styles.name}>{name}</Text>
        </View>
        <ChevronRight color={meridian.color.textSubtle} size={20} accessibilityElementsHidden />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: meridian.spacing.xs },
  sectionLabel: { ...typography.label, color: meridian.color.text },
  card: {
    minHeight: meridian.touchTarget.hit,
    flexDirection: "row",
    alignItems: "center",
    gap: meridian.spacing.sm,
    paddingVertical: meridian.spacing.sm,
    borderBottomColor: meridian.color.border,
    borderBottomWidth: 1,
  },
  pressed: { opacity: 0.8 },
  copy: { flex: 1, gap: 2 },
  label: { ...typography.label, color: meridian.color.primary },
  name: { ...typography.body, color: meridian.color.text, fontSize: 16, lineHeight: 21 },
});
