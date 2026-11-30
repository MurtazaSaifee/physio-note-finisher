import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { ChevronRight, Plus, SlidersHorizontal, X } from "lucide-react-native";

import type { PatientListItem } from "../../../../shared/contracts/patients";
import { useDebouncedValue } from "../../search/useDebouncedValue";
import { useBackGuard } from "../../ui/backGuard";
import { FloatingAddButton } from "../../ui/FloatingAddButton";
import { MeridianScreenHeader } from "../../ui/meridian/ScreenHeader";
import {
  MeridianButton,
  MeridianChip,
  MeridianEmptyState,
  MeridianInput,
  MeridianStatusPill,
} from "../../ui/meridian/primitives";
import { formatClinicalDate, formatClinicalDateTime } from "../../ui/formatClinicalDate";
import { meridian } from "../../ui/meridian/tokens";
import { typography } from "../../ui/meridian/typography";
import {
  getQueuedChanges,
  getSavedPatients,
  subscribeQueueChanges,
} from "../../offline/storage/queueStore";
import { usePatientList } from "../hooks/usePatients";
import { ContinueCard, type ResumeTarget } from "../components/ContinueCard";

type PatientListScreenProps = {
  onOpenPatient: (patientId: string) => void;
  onAddPatient: () => void;
  /** Open a note that is still waiting to send; sessionId is null for a note not yet on the server. */
  onOpenWaitingNote?: (patientId: string, sessionId: string | null) => void;
  isActive?: boolean;
  /** Highlighted when the profile is open beside the list. */
  selectedPatientId?: string;
  /** Change this value to clear search and filters and scroll back to the top (after a delete). */
  resetToken?: number;
  /** Last patient or note open this session; shown as a Continue card above the list. */
  resume?: ResumeTarget;
};

type WorkItem = {
  item: PatientListItem;
  label: string;
  detail: string;
};

const alphaOptions = ["All", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("")];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0] ?? "";
  const second = parts[1] ?? "";

  if (parts.length === 0) {
    return "?";
  }

  if (parts.length === 1) {
    return first.slice(0, 2).toUpperCase();
  }

  return `${first.charAt(0)}${second.charAt(0)}`.toUpperCase();
}

const formatDate = formatClinicalDate;

function formatLastVisit(value: string | null): string {
  return formatDate(value) ?? "No recent visit";
}

function formatNextAppointment(value: string): string {
  return formatClinicalDateTime(value) ?? "";
}

function patientDisambiguator(item: PatientListItem): string | null {
  const dateOfBirth = formatDate(item.dateOfBirth);
  if (dateOfBirth) {
    return `Born ${dateOfBirth}`;
  }

  const digits = item.phone?.replace(/\D/g, "") ?? "";
  if (digits.length >= 4) {
    return `Phone ending ${digits.slice(-4)}`;
  }

  return null;
}

function dateValue(value: string | null): number {
  if (!value) {
    return Number.NEGATIVE_INFINITY;
  }

  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

function getWorkItems(items: PatientListItem[], now: number): WorkItem[] {
  const activeItems = items.filter((item) => !item.archivedAt);
  const latestUnfinished = activeItems
    .filter((item) => item.unfinishedNoteCount > 0)
    .sort((left, right) => dateValue(right.updatedAt) - dateValue(left.updatedAt))[0];

  const workItems: WorkItem[] = latestUnfinished
    ? [{
      item: latestUnfinished,
      label: latestUnfinished.unfinishedNoteCount === 1 ? "Unfinished note" : "Unfinished notes",
      detail: `${latestUnfinished.unfinishedNoteCount} note${latestUnfinished.unfinishedNoteCount === 1 ? "" : "s"} still ${latestUnfinished.unfinishedNoteCount === 1 ? "needs" : "need"} attention`,
    }]
    : [];
  const nextAppointment = activeItems
    .filter((item) => item.id !== latestUnfinished?.id)
    .filter((item) => {
      const start = item.nextAppointment ? new Date(item.nextAppointment).getTime() : Number.NaN;
      return !Number.isNaN(start) && start >= now;
    })
    .sort((left, right) => dateValue(left.nextAppointment) - dateValue(right.nextAppointment))[0];

  if (nextAppointment?.nextAppointment) {
    workItems.push({
      item: nextAppointment,
      label: "Next appointment",
      detail: formatNextAppointment(nextAppointment.nextAppointment),
    });
  }

  return workItems;
}

function PatientRow({
  item,
  onOpenPatient,
  index,
  selected,
}: {
  item: PatientListItem;
  onOpenPatient: (patientId: string) => void;
  index: number;
  selected: boolean;
}): React.JSX.Element {
  const disambiguator = patientDisambiguator(item);
  const status = item.archivedAt
    ? { status: "archived" as const, label: "Archived" }
    : item.unfinishedNoteCount > 0
      ? { status: "draft" as const, label: "Unfinished note" }
      : item.recentSessionStatus
        ? { status: item.recentSessionStatus, label: undefined }
        : null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open patient record for ${item.fullName}${disambiguator ? `, ${disambiguator}` : ""}`}
      accessibilityState={{ selected }}
      testID={`patient-list-patient-${index}-card`}
      onPress={() => onOpenPatient(item.id)}
      style={({ pressed }) => [styles.patientRow, selected && styles.patientRowSelected, pressed && styles.rowPressed]}
    >
      <View style={styles.initialsBadge}>
        <Text style={styles.initialsText}>{getInitials(item.fullName)}</Text>
      </View>
      <View style={styles.patientCopy}>
        <View style={styles.patientTitleRow}>
          <Text style={styles.patientName}>{item.fullName}</Text>
          {status ? (
            <MeridianStatusPill
              status={status.status}
              {...(status.label ? { label: status.label } : {})}
            />
          ) : null}
        </View>
        {disambiguator ? <Text style={styles.metaText}>{disambiguator}</Text> : null}
        <Text style={styles.metaText}>Last visit {formatLastVisit(item.lastVisitDate)}</Text>
      </View>
      <ChevronRight color={meridian.color.textSubtle} size={20} accessibilityElementsHidden />
    </Pressable>
  );
}

export function PatientListScreen({
  onOpenPatient,
  onAddPatient,
  onOpenWaitingNote,
  isActive = true,
  selectedPatientId,
  resetToken,
  resume,
}: PatientListScreenProps): React.JSX.Element {
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query, 300);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [alpha, setAlpha] = useState("All");
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const [seenResetToken, setSeenResetToken] = useState(resetToken);
  if (resetToken !== seenResetToken) {
    setSeenResetToken(resetToken);
    setIsFilterOpen(false);
    setQuery("");
    setIncludeArchived(false);
    setAlpha("All");
  }
  useEffect(() => {
    scrollRef.current?.scrollTo?.({ y: 0, animated: false });
  }, [resetToken]);

  const listQuery = usePatientList({
    query: debouncedQuery,
    includeArchived,
  }, { enabled: isActive });
  const isSearchUpdating = query !== debouncedQuery;

  // With no connection, fall back to the saved copy of the last good list.
  const savedItems = useMemo<PatientListItem[]>(
    () =>
      listQuery.isError && !includeArchived
        ? getSavedPatients().map((saved) => ({
            ...saved,
            sex: null,
            phone: null,
            email: null,
            addressLine: null,
            conditionTags: [],
            unfinishedNoteCount: 0,
            recentSessionStatus: null,
            nextAppointment: null,
            archivedAt: null,
            createdAt: "",
            updatedAt: "",
          }))
        : [],
    [listQuery.isError, includeArchived],
  );
  const sourceItems = listQuery.data?.items ?? savedItems;
  const isShowingSavedList = !listQuery.data && savedItems.length > 0;

  const queueSignature = useSyncExternalStore(
    subscribeQueueChanges,
    () => getQueuedChanges().map((change) => change.id).join("|"),
    () => "",
  );
  const waitingNotes = useMemo(() => {
    const seen = new Set<string>();
    const rows: Array<{ patientId: string; sessionId: string | null; name: string }> = [];
    for (const change of getQueuedChanges()) {
      if (change.type === "appointmentEdit" || seen.has(change.patientId)) continue;
      seen.add(change.patientId);
      const known = sourceItems.find((item) => item.id === change.patientId)
        ?? getSavedPatients().find((saved) => saved.id === change.patientId);
      rows.push({
        patientId: change.patientId,
        sessionId: change.type === "noteEdit" ? change.sessionId : null,
        name: known?.fullName ?? "Patient",
      });
    }
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueSignature, sourceItems]);

  const filteredItems = useMemo(() => {
    const items = sourceItems;
    const search = debouncedQuery.trim().toLowerCase();

    const bySearch = search.length === 0
      ? items
      : items.filter((item) =>
        item.fullName.toLowerCase().includes(search)
        || (item.phone?.toLowerCase() ?? "").includes(search)
        || (item.email?.toLowerCase() ?? "").includes(search),
      );

    return alpha === "All"
      ? bySearch
      : bySearch.filter((item) => item.fullName.toUpperCase().startsWith(alpha));
  }, [alpha, debouncedQuery, sourceItems]);
  const computedWorkItems = useMemo(
    () => getWorkItems(sourceItems, Date.now()),
    [sourceItems],
  );
  // Keep the Today card in place while a search narrows the list, so the page does not jump.
  const lastWorkItemsRef = useRef<WorkItem[]>([]);
  if (debouncedQuery.trim().length === 0) {
    lastWorkItemsRef.current = computedWorkItems;
  }
  const workItems = debouncedQuery.trim().length === 0 ? computedWorkItems : lastWorkItemsRef.current;
  const hasActiveFilters = includeArchived || alpha !== "All";
  const isSearching = debouncedQuery.trim().length > 0 || hasActiveFilters;
  const countLabel = listQuery.isLoading || (listQuery.isError && !isShowingSavedList)
    ? "— patients"
    : `${filteredItems.length} patient${filteredItems.length === 1 ? "" : "s"}`;

  // Back first closes the filter panel and clears the search, then leaves.
  const hasSearchState = isFilterOpen || query.length > 0 || hasActiveFilters;
  const handleBack = useCallback(() => {
    setIsFilterOpen(false);
    setQuery("");
    setIncludeArchived(false);
    setAlpha("All");
    return true;
  }, []);
  useBackGuard(isActive && hasSearchState ? handleBack : null);

  function clearFilters(): void {
    setIncludeArchived(false);
    setAlpha("All");
  }

  return (
    <View style={styles.root}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={0}
        style={styles.keyboardRoot}
      >
        <ScrollView
          ref={scrollRef}
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={styles.screen}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
        >
          <MeridianScreenHeader
            title="Patients"
            variant="root"
            action={(
              <MeridianButton
                accessibilityLabel="Add patient"
                icon={<Plus color={meridian.color.primary} size={18} accessibilityElementsHidden />}
                label="Add"
                onPress={onAddPatient}
                testID="patient-list-add-patient-button"
                variant="ghost"
              />
            )}
          />

          {resume ? (
            <ContinueCard
              resume={resume}
              onOpenPatient={onOpenPatient}
              onOpenNote={(patientId, sessionId) => onOpenWaitingNote?.(patientId, sessionId)}
            />
          ) : null}

          {waitingNotes.length > 0 && onOpenWaitingNote ? (
            <View style={styles.todaySection}>
              <Text accessibilityRole="header" style={styles.sectionLabel}>Waiting to send</Text>
              {waitingNotes.map((row, index) => (
                <Pressable
                  key={row.patientId}
                  accessibilityRole="button"
                  accessibilityLabel={`${row.name}, note waiting to send, saved on this phone`}
                  testID={`patient-list-waiting-${index}-card`}
                  onPress={() => onOpenWaitingNote(row.patientId, row.sessionId)}
                  style={({ pressed }) => [styles.workItem, pressed && styles.rowPressed]}
                >
                  <View style={styles.workItemCopy}>
                    <Text style={styles.workItemLabel}>Waiting to send</Text>
                    <Text style={styles.workItemName}>{row.name}</Text>
                    <Text style={styles.metaText}>Saved on this phone. Opens the note.</Text>
                  </View>
                  <ChevronRight color={meridian.color.textSubtle} size={20} accessibilityElementsHidden />
                </Pressable>
              ))}
            </View>
          ) : null}

          {workItems.length > 0 ? (
            <View style={styles.todaySection}>
              <Text accessibilityRole="header" style={styles.sectionLabel}>Today</Text>
              {workItems.map((workItem, index) => (
                <Pressable
                  key={workItem.item.id}
                  accessibilityRole="button"
                  accessibilityLabel={`${workItem.item.fullName}, ${workItem.label.toLowerCase()}, ${workItem.detail}`}
                  testID={`patient-list-work-item-${index}-card`}
                  onPress={() => onOpenPatient(workItem.item.id)}
                  style={({ pressed }) => [styles.workItem, pressed && styles.rowPressed]}
                >
                  <View style={styles.workItemCopy}>
                    <Text style={styles.workItemLabel}>{workItem.label}</Text>
                    <Text style={styles.workItemName}>{workItem.item.fullName}</Text>
                    <Text style={styles.metaText}>{workItem.detail}</Text>
                  </View>
                  <ChevronRight color={meridian.color.textSubtle} size={20} accessibilityElementsHidden />
                </Pressable>
              ))}
            </View>
          ) : null}

          <View style={styles.searchSection}>
            <View style={styles.searchRow}>
              <View style={styles.searchInputWrap}>
                <MeridianInput
                  placeholder="Search name, phone, or email"
                  value={query}
                  onChangeText={(value) => {
                    setQuery(value);
                  }}
                  keyboardType={/^\d+$/.test(query) ? "number-pad" : "default"}
                  accessibilityLabel="Search patients"
                  accessibilityHint="Search by name, phone, or email"
                  testID="patient-list-search-input"
                />
              </View>
              {query.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Clear patient search"
                  testID="patient-list-clear-search-button"
                  onPress={() => setQuery("")}
                  style={({ pressed }) => [styles.clearSearchButton, pressed && styles.rowPressed]}
                >
                  <X color={meridian.color.primary} size={18} accessibilityElementsHidden />
                </Pressable>
              ) : null}
            </View>
            {isSearchUpdating ? (
              <Text
                testID="patient-list-search-status"
                accessibilityLiveRegion="polite"
                style={styles.searchStatus}
              >
                Updating patients...
              </Text>
            ) : null}
          </View>

          <View style={styles.directoryHeader}>
            <Text accessibilityRole="header" style={styles.sectionLabel}>Patients</Text>
            <View style={styles.directoryActions}>
              <Text testID="patient-list-count-label" style={styles.countLabel}>{countLabel}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={isFilterOpen ? "Hide patient filters" : "Show patient filters"}
                accessibilityState={{ expanded: isFilterOpen }}
                testID="patient-list-filter-button"
                onPress={() => setIsFilterOpen((current) => !current)}
                style={({ pressed }) => [styles.filterButton, pressed && styles.rowPressed]}
              >
                <SlidersHorizontal color={meridian.color.primary} size={17} accessibilityElementsHidden />
                <Text style={styles.filterText}>Filters{hasActiveFilters ? " •" : ""}</Text>
              </Pressable>
            </View>
          </View>

          {isFilterOpen ? (
            <View style={styles.filterPanel} testID="patient-list-filter-panel">
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel="Include archived charts"
                accessibilityState={{ checked: includeArchived }}
                testID="patient-list-include-archived-chip"
                onPress={() => setIncludeArchived((current) => !current)}
                style={({ pressed }) => [styles.archiveFilterRow, pressed && styles.rowPressed]}
              >
                <Text style={styles.filterPanelText}>Include archived charts</Text>
                <View style={[styles.archiveToggle, includeArchived && styles.archiveToggleOn]}>
                  <View style={[styles.archiveToggleThumb, includeArchived && styles.archiveToggleThumbOn]} />
                </View>
              </Pressable>
              <Text style={styles.filterPanelText}>Browse by letter</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <View style={styles.alphaRow}>
                  {alphaOptions.map((letter) => (
                    <MeridianChip
                      key={letter}
                      label={letter}
                      selected={alpha === letter}
                      onPress={() => setAlpha(letter)}
                      testID={`patient-list-alpha-${letter.toLowerCase()}-chip`}
                    />
                  ))}
                </View>
              </ScrollView>
              {hasActiveFilters ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Clear patient filters"
                  testID="patient-list-clear-filters-button"
                  onPress={clearFilters}
                  style={({ pressed }) => [styles.clearFiltersButton, pressed && styles.rowPressed]}
                >
                  <Text style={styles.clearFiltersText}>Clear filters</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          <View style={styles.resultsSection}>
            {listQuery.isLoading ? (
              <Text accessibilityLiveRegion="polite" style={styles.emptyText}>Loading patients...</Text>
            ) : listQuery.isError && !isShowingSavedList ? (
              <MeridianEmptyState
                title="We could not load patients"
                message="Check the connection and try again."
                testID="patient-list-error-state"
                action={(
                  <MeridianButton
                    label="Try again"
                    variant="secondary"
                    onPress={() => {
                      void listQuery.refetch();
                    }}
                    testID="patient-list-retry-button"
                  />
                )}
              />
            ) : filteredItems.length ? (
              <View style={styles.results}>
                {isShowingSavedList ? (
                  <Text accessibilityLiveRegion="polite" style={styles.metaText} testID="patient-list-saved-list-line">
                    Showing saved list. Offline.
                  </Text>
                ) : null}
                {filteredItems.map((item, index) => (
                  <PatientRow
                    key={item.id}
                    item={item}
                    index={index}
                    selected={item.id === selectedPatientId}
                    onOpenPatient={onOpenPatient}
                  />
                ))}
              </View>
            ) : (
              isSearching ? (
                <MeridianEmptyState
                  title="No patients found"
                  message={
                    includeArchived
                      ? "Try another search or add a new patient."
                      : "Archived charts are hidden. Try another search, include archived charts, or add a new patient."
                  }
                  testID="patient-list-empty-state"
                  action={
                    includeArchived ? undefined : (
                      <MeridianButton
                        label="Include archived"
                        variant="ghost"
                        onPress={() => setIncludeArchived(true)}
                        testID="patient-list-empty-include-archived-button"
                      />
                    )
                  }
                />
              ) : (
                <MeridianEmptyState
                  title="No patients yet"
                  message="Add your first patient to start documenting visits."
                  testID="patient-list-empty-state"
                  action={
                    <MeridianButton
                      label="Add your first patient"
                      variant="primary"
                      onPress={onAddPatient}
                      testID="patient-list-empty-add-button"
                    />
                  }
                />
              )
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
      <FloatingAddButton label="Add patient" onPress={onAddPatient} testID="patient-list-fab-add-button" />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: meridian.color.background,
  },
  keyboardRoot: {
    flex: 1,
    backgroundColor: meridian.color.background,
  },
  screen: {
    paddingHorizontal: meridian.spacing.lg,
    paddingTop: meridian.spacing.md,
    paddingBottom: 112,
    gap: meridian.spacing.lg,
    backgroundColor: meridian.color.background,
  },
  todaySection: {
    gap: meridian.spacing.xs,
  },
  sectionLabel: {
    ...typography.label,
    color: meridian.color.text,
  },
  workItem: {
    minHeight: meridian.touchTarget.hit,
    flexDirection: "row",
    alignItems: "center",
    gap: meridian.spacing.sm,
    paddingVertical: meridian.spacing.sm,
    borderBottomColor: meridian.color.border,
    borderBottomWidth: 1,
  },
  workItemCopy: {
    flex: 1,
    gap: 2,
  },
  workItemLabel: {
    ...typography.label,
    color: meridian.color.primary,
  },
  workItemName: {
    ...typography.body,
    color: meridian.color.text,
    fontSize: 16,
    lineHeight: 21,
  },
  searchSection: {
    gap: meridian.spacing.xs,
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: meridian.spacing.sm,
  },
  searchInputWrap: {
    flex: 1,
  },
  clearSearchButton: {
    minWidth: meridian.touchTarget.hit,
    minHeight: meridian.touchTarget.hit,
    justifyContent: "center",
    alignItems: "center",
  },
  searchStatus: {
    ...typography.label,
    color: meridian.color.textSubtle,
  },
  directoryHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: meridian.spacing.md,
  },
  directoryActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: meridian.spacing.sm,
  },
  countLabel: {
    ...typography.label,
    color: meridian.color.textSubtle,
    fontWeight: "400",
  },
  filterButton: {
    minHeight: meridian.touchTarget.hit,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: meridian.spacing.sm,
  },
  filterText: {
    ...typography.label,
    color: meridian.color.primary,
  },
  filterPanel: {
    gap: meridian.spacing.sm,
    paddingTop: meridian.spacing.sm,
    borderTopColor: meridian.color.border,
    borderTopWidth: 1,
  },
  archiveFilterRow: {
    minHeight: meridian.touchTarget.hit,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: meridian.spacing.md,
  },
  filterPanelText: {
    ...typography.label,
    color: meridian.color.text,
  },
  archiveToggle: {
    width: 48,
    height: 28,
    padding: 2,
    borderRadius: 14,
    backgroundColor: meridian.color.surfaceMuted,
    borderWidth: 1,
    borderColor: meridian.color.border,
    justifyContent: "center",
  },
  archiveToggleOn: {
    backgroundColor: meridian.color.primary,
    borderColor: meridian.color.primary,
  },
  archiveToggleThumb: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: meridian.color.surface,
    alignSelf: "flex-start",
  },
  archiveToggleThumbOn: {
    alignSelf: "flex-end",
  },
  alphaRow: {
    flexDirection: "row",
    gap: meridian.spacing.xs,
    paddingRight: meridian.spacing.md,
  },
  clearFiltersButton: {
    minHeight: meridian.touchTarget.hit,
    alignSelf: "flex-start",
    justifyContent: "center",
  },
  clearFiltersText: {
    ...typography.label,
    color: meridian.color.primary,
  },
  resultsSection: {
    gap: meridian.spacing.sm,
  },
  results: {
    borderTopColor: meridian.color.border,
    borderTopWidth: 1,
  },
  patientRow: {
    minHeight: 68,
    flexDirection: "row",
    alignItems: "center",
    gap: meridian.spacing.sm,
    paddingVertical: meridian.spacing.sm,
    borderBottomColor: meridian.color.border,
    borderBottomWidth: 1,
  },
  patientRowSelected: {
    marginHorizontal: -meridian.spacing.sm,
    paddingHorizontal: meridian.spacing.sm,
    borderRadius: meridian.radius.control,
    backgroundColor: meridian.color.primarySoft,
  },
  rowPressed: {
    opacity: 0.72,
  },
  initialsBadge: {
    width: 40,
    height: 40,
    borderRadius: meridian.radius.chip,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: meridian.color.primarySoft,
  },
  initialsText: {
    ...typography.label,
    color: meridian.color.primary,
  },
  patientCopy: {
    flex: 1,
    gap: 2,
  },
  patientTitleRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: meridian.spacing.sm,
  },
  patientName: {
    flex: 1,
    // In the narrow tablet list pane the status pill moves under the name
    // instead of squeezing it into broken words.
    minWidth: 120,
    ...typography.body,
    color: meridian.color.text,
    fontSize: 16,
    lineHeight: 21,
  },
  metaText: {
    ...typography.label,
    color: meridian.color.textSubtle,
    fontWeight: "400",
  },
  emptyText: {
    ...typography.body,
    color: meridian.color.textSubtle,
  },
});
