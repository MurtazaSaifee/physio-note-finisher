import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import DateTimePicker from "@react-native-community/datetimepicker";
import type { DateTimePickerEvent } from "@react-native-community/datetimepicker";

import { formatClinicalDate } from "../../ui/formatClinicalDate";
import { meridian } from "../../ui/meridian/tokens";
import { typography } from "../../ui/meridian/typography";

export function formatDateInputValue(date: Date): string {
  const offset = date.getTimezoneOffset();
  const localDate = new Date(date.getTime() - offset * 60 * 1000);
  return localDate.toISOString().split("T")[0] ?? "";
}

export function formatTimeInputValue(date: Date): string {
  return `${date.getHours().toString().padStart(2, "0")}:${date
    .getMinutes()
    .toString()
    .padStart(2, "0")}`;
}

/** Rounds up to the next quarter hour so a new visit never starts at "now". */
export function nextQuarterHour(from: Date): Date {
  const rounded = new Date(from);
  rounded.setSeconds(0, 0);
  const minutes = rounded.getMinutes();
  rounded.setMinutes(minutes + ((15 - (minutes % 15)) % 15 || 15));
  return rounded;
}

export function parseLocalDateValue(value: string): Date | null {
  const values = value.split("-").map(Number);
  const yearValue = values[0];
  const monthValue = values[1];
  const dayValue = values[2];
  if (
    values.length !== 3 ||
    yearValue === undefined ||
    monthValue === undefined ||
    dayValue === undefined ||
    !Number.isInteger(yearValue) ||
    !Number.isInteger(monthValue) ||
    !Number.isInteger(dayValue)
  ) {
    return null;
  }

  const date = new Date(yearValue, monthValue - 1, dayValue);
  return date.getFullYear() === yearValue &&
      date.getMonth() === monthValue - 1 &&
      date.getDate() === dayValue
    ? date
    : null;
}

function formatDateDisplayValue(dateValue: string): string {
  return formatClinicalDate(dateValue) ?? "Select date";
}

function getTimezoneOffsetString(date: Date): string {
  const offset = date.getTimezoneOffset();
  const sign = offset <= 0 ? "+" : "-";
  const absoluteOffset = Math.abs(offset);
  const hours = Math.floor(absoluteOffset / 60).toString().padStart(2, "0");
  const minutes = (absoluteOffset % 60).toString().padStart(2, "0");
  return `${sign}${hours}:${minutes}`;
}

export function formatScheduledAtValue(dateValue: string, timeValue: string): string | null {
  const date = parseLocalDateValue(dateValue);
  const timeValues = timeValue.split(":").map(Number);
  const hours = timeValues[0];
  const minutes = timeValues[1];
  if (
    !date ||
    timeValues.length !== 2 ||
    hours === undefined ||
    minutes === undefined ||
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return null;
  }

  const localDateTime = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    hours,
    minutes,
  );
  if (
    localDateTime.getFullYear() !== date.getFullYear() ||
    localDateTime.getMonth() !== date.getMonth() ||
    localDateTime.getDate() !== date.getDate() ||
    localDateTime.getHours() !== hours ||
    localDateTime.getMinutes() !== minutes
  ) {
    return null;
  }

  return `${dateValue}T${timeValue}:00${getTimezoneOffsetString(localDateTime)}`;
}

const TIME_CHIPS = ["09:00", "10:00", "11:00", "12:00", "14:00", "15:00", "16:00", "17:00"];

function dayOffset(days: number): string {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return formatDateInputValue(day);
}

type Props = {
  dateValue: string;
  timeValue: string;
  onDateChange: (value: string) => void;
  onTimeChange: (value: string) => void;
  /** Prefix for testIDs, e.g. "new-appointment". */
  testIDPrefix: string;
};

function Chip({
  label,
  selected,
  onPress,
  testID,
  accessibilityLabel,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID: string;
  accessibilityLabel: string;
}): React.JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected }}
      testID={testID}
      onPress={onPress}
      style={[styles.chip, selected && styles.chipSelected]}
    >
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

export function WhenPicker({
  dateValue,
  timeValue,
  onDateChange,
  onTimeChange,
  testIDPrefix,
}: Props): React.JSX.Element {
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showTimePicker, setShowTimePicker] = useState(false);
  const days = [
    { key: "today", label: "Today", value: dayOffset(0) },
    { key: "tomorrow", label: "Tomorrow", value: dayOffset(1) },
    { key: "next-week", label: "Next week", value: dayOffset(7) },
  ];
  const dayIsPreset = days.some((day) => day.value === dateValue);
  const timeIsPreset = TIME_CHIPS.includes(timeValue);

  const handleDateChange = (event: DateTimePickerEvent, selectedDate?: Date) => {
    setShowDatePicker(false);
    if (event.type === "set" && selectedDate) {
      onDateChange(formatDateInputValue(selectedDate));
    }
  };
  const handleTimeChange = (event: DateTimePickerEvent, selectedDate?: Date) => {
    setShowTimePicker(false);
    if (event.type === "set" && selectedDate) {
      onTimeChange(formatTimeInputValue(selectedDate));
    }
  };

  return (
    <>
      <View style={styles.section}>
        <Text style={styles.sectionLabel}>Date</Text>
        <View style={styles.chipRow}>
          {days.map((day) => (
            <Chip
              key={day.key}
              label={day.label}
              selected={day.value === dateValue}
              accessibilityLabel={day.label}
              testID={`${testIDPrefix}-date-${day.key}-chip`}
              onPress={() => onDateChange(day.value)}
            />
          ))}
          <Chip
            label={dayIsPreset ? "Other date" : formatDateDisplayValue(dateValue)}
            selected={!dayIsPreset}
            accessibilityLabel="Select date"
            testID={`${testIDPrefix}-date-picker`}
            onPress={() => setShowDatePicker(true)}
          />
        </View>
        {showDatePicker && (
          <DateTimePicker
            value={(dateValue ? parseLocalDateValue(dateValue) : null) ?? new Date()}
            mode="date"
            display="default"
            onChange={handleDateChange}
            testID={`${testIDPrefix}-date-datetimepicker`}
          />
        )}
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionLabel}>Time</Text>
        <View style={styles.chipRow}>
          {TIME_CHIPS.map((time) => (
            <Chip
              key={time}
              label={time}
              selected={time === timeValue}
              accessibilityLabel={`${time}`}
              testID={`${testIDPrefix}-time-${time.replace(":", "")}-chip`}
              onPress={() => onTimeChange(time)}
            />
          ))}
          <Chip
            label={timeIsPreset || !timeValue ? "Other time" : timeValue}
            selected={!timeIsPreset && Boolean(timeValue)}
            accessibilityLabel="Select time"
            testID={`${testIDPrefix}-time-picker`}
            onPress={() => setShowTimePicker(true)}
          />
        </View>
        {showTimePicker && (
          <DateTimePicker
            value={timeValue ? new Date(`2000-01-01T${timeValue}`) : new Date(2000, 0, 1, 9, 0)}
            mode="time"
            display="default"
            onChange={handleTimeChange}
            testID={`${testIDPrefix}-time-datetimepicker`}
          />
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  section: { gap: meridian.spacing.xs },
  sectionLabel: { ...typography.label, color: meridian.color.text },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: meridian.spacing.sm },
  chip: {
    minHeight: 48,
    minWidth: 72,
    paddingHorizontal: meridian.spacing.md,
    borderRadius: meridian.radius.control,
    backgroundColor: meridian.color.surface,
    borderWidth: 1,
    borderColor: meridian.color.border,
    alignItems: "center",
    justifyContent: "center",
  },
  chipSelected: {
    borderColor: meridian.color.primary,
    backgroundColor: meridian.color.primarySoft,
  },
  chipText: { ...typography.label, color: meridian.color.text },
  chipTextSelected: { color: meridian.color.primary, fontWeight: "600" },
});
