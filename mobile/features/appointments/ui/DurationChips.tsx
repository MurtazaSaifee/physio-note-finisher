import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { meridian } from "../../ui/meridian/tokens";
import { typography } from "../../ui/meridian/typography";

const DURATION_CHOICES = [15, 30, 45, 60];

export function DurationChips({
  value,
  onChange,
  testIDPrefix,
}: {
  value: number;
  onChange: (minutes: number) => void;
  testIDPrefix: string;
}): React.JSX.Element {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionLabel}>Duration</Text>
      <View style={styles.row}>
        {DURATION_CHOICES.map((min) => (
          <Pressable
            key={min}
            accessibilityRole="button"
            accessibilityLabel={`${min} minutes`}
            accessibilityState={{ selected: value === min }}
            testID={`${testIDPrefix}-duration-${min}-chip`}
            onPress={() => onChange(min)}
            style={[styles.chip, value === min && styles.chipSelected]}
          >
            <Text style={[styles.chipText, value === min && styles.chipTextSelected]}>
              {min} min
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: meridian.spacing.xs },
  sectionLabel: { ...typography.label, color: meridian.color.text },
  row: { flexDirection: "row", gap: meridian.spacing.sm },
  chip: {
    flex: 1,
    minHeight: meridian.touchTarget.hit,
    justifyContent: "center",
    paddingVertical: meridian.spacing.sm,
    borderRadius: meridian.radius.control,
    backgroundColor: meridian.color.surface,
    borderWidth: 1,
    borderColor: meridian.color.border,
    alignItems: "center",
  },
  chipSelected: {
    borderColor: meridian.color.primary,
    backgroundColor: meridian.color.primarySoft,
  },
  chipText: { ...typography.label, color: meridian.color.text },
  chipTextSelected: { color: meridian.color.primary, fontWeight: "600" },
});
