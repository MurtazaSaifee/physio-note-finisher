import React from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { Plus } from "lucide-react-native";

import { meridian } from "./meridian/tokens";
import { typography } from "./meridian/typography";

type FloatingAddButtonProps = {
  label: string;
  onPress?: (() => void) | undefined;
  testID: string;
};

/** Solid primary Add button, bottom right, within thumb reach (design.md section 4). */
export function FloatingAddButton({ label, onPress, testID }: FloatingAddButtonProps): React.JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      <Plus color={meridian.color.surface} size={20} accessibilityElementsHidden />
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    position: "absolute",
    right: meridian.spacing.lg,
    bottom: meridian.spacing.lg,
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: meridian.spacing.xs,
    paddingHorizontal: meridian.spacing.lg,
    borderRadius: 28,
    backgroundColor: meridian.color.primary,
  },
  pressed: {
    opacity: 0.85,
  },
  label: {
    ...typography.label,
    color: meridian.color.surface,
  },
});
