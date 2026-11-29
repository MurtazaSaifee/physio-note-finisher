import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ErrorBoundary } from "./features/ui/meridian/ErrorBoundary";
import { BackHandler, ScrollView, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as SecureStore from "expo-secure-store";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SignInScreen } from "./app/(auth)/sign-in";
import { SignUpScreen } from "./app/(auth)/sign-up";
import { VerifyEmailOtpScreen } from "./app/(auth)/verify-email-otp";
import { ForgotPasswordScreen } from "./app/(auth)/forgot-password";
import { ClinicalSettingsScreen } from "./app/(app)/settings";
import { PasswordChangeScreen } from "./app/(app)/settings/password";
import { useGetProfile } from "./features/settings/api/useGetProfile";
import { hasOfflineWork } from "./features/offline/storage/queueStore";
import { runBackGuard } from "./features/ui/backGuard";
import { takeSessionExpired, takeSignInNotice } from "./features/auth/sessionNotice";
import { clearSignUpDraft } from "./features/auth/signUpDraft";
import {
  AuthProvider,
  useAuth,
  type ProviderSessionManager,
} from "./features/auth/providers/AuthProvider";
import {
  createAuthApi,
  isEmailVerificationRequiredError,
} from "./features/auth/services/authApi";
import { SessionManager } from "./features/auth/services/sessionManager";
import {
  ManualSoapComposerScreen,
  type ComposerEntryMode,
  type DocumentationSource,
} from "./features/notes/screens/ManualSoapComposerScreen";
import { TemplateEditorScreen } from "./features/notes/screens/TemplateEditorScreen";
import type { TemplateKey } from "../shared/contracts/notes";
import type { CopyForwardScaffold } from "../shared/contracts/sessions";
import type { VoiceUploadCompleteResponse } from "../shared/contracts/voice";
import { StartSessionScreen } from "./features/intake/screens/StartSessionScreen";
import { TemplateLibraryScreen } from "./features/intake/screens/TemplateLibraryScreen";
import type { ResumeTarget } from "./features/patients/components/ContinueCard";
import { PatientListScreen } from "./features/patients/screens/PatientListScreen";
import { CreatePatientScreen } from "./features/patients/screens/CreatePatientScreen";
import { PatientProfileScreen } from "./features/patients/screens/PatientProfileScreen";
import { resolveApiBaseUrl } from "./features/runtime/apiBaseUrl";
import { MeridianProvider } from "./features/ui/meridian/MeridianProvider";
import { MeridianButton, MeridianEmptyState } from "./features/ui/meridian/primitives";
import { READING_MAX_WIDTH, useAdaptiveLayout } from "./features/ui/meridian/layout";
import { meridian } from "./features/ui/meridian/tokens";
import { MeridianProtectedShell, MeridianDestinationKey } from "./features/ui/meridian/shell";
import { AppSyncOverlay } from "./features/offline/components/AppSyncOverlay";
import { TranscriptReviewScreen } from "./features/voice/screens/TranscriptReviewScreen";
import { VoiceCaptureScreen } from "./features/voice/screens/VoiceCaptureScreen";
import { useDeleteRecording } from "./features/voice/hooks/useDeleteRecording";
import { CalendarScreen } from "./features/appointments/screens/CalendarScreen";
import { NewAppointmentScreen } from "./features/appointments/screens/NewAppointmentScreen";
import { ChangeTimeScreen } from "./features/appointments/screens/ChangeTimeScreen";
import { AppointmentDetailScreen } from "./features/appointments/screens/AppointmentDetailScreen";
import { ExportShareScreen } from "./features/exports/screens/ExportShareScreen";
import type { LastVisitSeed } from "./features/intake/screens/StartSessionScreen";
import { ReadOnlyNotePreviewScreen } from "./features/exports/screens/ReadOnlyNotePreviewScreen";
import { AuditHistoryScreen } from "./features/audit/screens/AuditHistoryScreen";

type ScreenKey =
  | "patients"
  | "new-patient"
  | "patient-profile"
  | "start-session"
  | "template-library"
  | "template-editor"
  | "voice-capture"
  | "transcript-review"
  | "note"
  | "settings"
  | "settings-password"
  | "calendar"
  | "new-appointment"
  | "appointment-detail"
  | "export-share"
  | "read-only-preview"
  | "audit";
type AuthScreenKey =
  | "sign-in"
  | "sign-up"
  | "verify-email-otp"
  | "forgot-password";
type VerifyEmailBackTarget = "sign-in" | "sign-up";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});

function createSessionManager(): ProviderSessionManager {
  const sessionManager = new SessionManager({
    authApi: createAuthApi(resolveApiBaseUrl()),
  });

  return {
    signIn: (email, password) => sessionManager.signIn(email, password),
    applyTokens: (tokens) => sessionManager.applyTokens(tokens),
    signOut: () => sessionManager.signOut(),
    restoreSession: async () =>
      (await sessionManager.restoreSession()) === "authenticated"
        ? "authenticated"
        : "unauthenticated",
    runAuthenticatedRequest: (request) =>
      sessionManager.runAuthenticatedRequest(request),
  };
}

function ShellPanel({
  active,
  persist = false,
  column = false,
  width,
  children,
}: {
  active: boolean;
  persist?: boolean;
  /** Keep the screen in a centred reading column (wide screens, single pane). */
  column?: boolean;
  /** Fixed width for the list pane of a two-pane layout. */
  width?: number;
  children: React.ReactNode;
}): React.JSX.Element | null {
  if (!active && !persist) {
    return null;
  }
  return (
    <View
      pointerEvents={active ? "auto" : "none"}
      style={[
        styles.panel,
        width !== undefined && [styles.listPane, { width }],
        !active && persist && styles.panelHidden,
      ]}
    >
      {column ? <View style={styles.readingColumn}>{children}</View> : children}
    </View>
  );
}

function DetailPlaceholder({
  title,
  message,
  testID,
}: {
  title: string;
  message: string;
  testID: string;
}): React.JSX.Element {
  return (
    <View style={styles.detailPlaceholder}>
      <MeridianEmptyState title={title} message={message} testID={testID} />
    </View>
  );
}

function MissingClinicState({
  isLoading,
  isError,
  onRetry,
  onBack,
  backLabel,
}: {
  isLoading?: boolean;
  isError?: boolean;
  onRetry: () => void;
  onBack: () => void;
  backLabel: string;
}): React.JSX.Element {
  const title = isLoading
    ? "Loading clinic context"
    : isError
      ? "Clinic context could not load"
      : "Clinic context unavailable";
  const body = isLoading
    ? "Preparing secure clinic context..."
    : isError
      ? "We couldn't load your clinic details. Check your connection and try again, or go back safely."
      : "Clinic details are required for voice capture, transcription review, and export. Try again or go back safely.";
  return (
    <View style={styles.loadingScreen}>
      <Text style={styles.loadingTitle}>{title}</Text>
      <Text style={styles.loadingText}>{body}</Text>
      <View style={styles.clinicStateActions}>
        <MeridianButton
          label={isLoading ? "Loading..." : "Try again"}
          onPress={onRetry}
          {...(isLoading ? { disabled: true } : {})}
          testID="clinic-context-retry-button"
        />
        <MeridianButton
          label={backLabel}
          variant="secondary"
          onPress={onBack}
          testID="clinic-context-back-button"
        />
      </View>
    </View>
  );
}

function AppShell(): React.JSX.Element {
  const { status, signIn, applyTokens } = useAuth();
  const layout = useAdaptiveLayout();
  const profileQuery = useGetProfile();
  const [screen, setScreenRaw] = useState<ScreenKey>("patients");
  const setScreen = useCallback((next: ScreenKey) => {
    setScreenRaw(next);
  }, []);
  const [authScreen, setAuthScreen] = useState<AuthScreenKey>("sign-in");
  const [sessionExpired, setSessionExpired] = useState(false);
  const [signInNoticeText, setSignInNoticeText] = useState<string | null>(null);
  const [profileNotice, setProfileNotice] = useState("");
  const [patientListResetToken, setPatientListResetToken] = useState(0);
  const [verificationEmail, setVerificationEmail] = useState("");
  const [verifyEmailBackTarget, setVerifyEmailBackTarget] =
    useState<VerifyEmailBackTarget>("sign-up");
  const [selectedPatientId, setSelectedPatientId] = useState<string>("");
  const [selectedSessionId, setSelectedSessionId] = useState<string>("");
  // The last patient or note open in this app session, for the Continue card on
  // Patients. Ids only, in memory only: names are looked up when the card shows.
  const [resumeTarget, setResumeTarget] = useState<ResumeTarget | null>(null);
  const [copyForwardDraft, setCopyForwardDraft] = useState<null | {
    token: string;
    scaffold: CopyForwardScaffold;
  }>(null);
  const startNoteFromLastVisit = (patientId: string, seed: LastVisitSeed) => {
    clearVoiceDraftState();
    setSelectedPatientId(patientId);
    setSelectedSessionId("");
    setCopyForwardDraft({
      token: `copy-forward:${Date.now()}`,
      scaffold: {
        patientId,
        sourceSessionId: seed.sessionId,
        selectedSections: seed.plan ? ["priorPlan"] : [],
        priorPlan: seed.plan || null,
        priorAssessment: seed.assessment || null,
        carryForwardContext: null,
        sourceSessionDate: seed.sessionDate,
      },
    });
    setSelectedTemplateKey(null);
    setNoteEntryMode("review");
    setNoteInitialSource("ai");
    setNoteBackTarget("patient-profile");
    setScreen("note");
  };
  const [selectedTemplateKey, setSelectedTemplateKey] =
    useState<TemplateKey | null>(null);
  const [selectedVoiceJobId, setSelectedVoiceJobId] = useState<string>("");
  const [selectedTranscriptText, setSelectedTranscriptText] = useState<string>("");
  const [soapGenerationRequest, setSoapGenerationRequest] = useState<null | {
    id: string;
    transcriptText: string;
  }>(null);
  const [selectedAppointmentId, setSelectedAppointmentId] = useState<string>("");
  // Set while the New appointment panel is showing the Change time editor.
  const [changeTimeAppointmentId, setChangeTimeAppointmentId] = useState<string>("");
  const [calendarFocusDate, setCalendarFocusDate] = useState<string | undefined>(undefined);
  const [newAppointmentBackTarget, setNewAppointmentBackTarget] =
    useState<ScreenKey>("calendar");
  const [appointmentDetailBackTarget, setAppointmentDetailBackTarget] =
    useState<ScreenKey>("calendar");
  const [noteBackTarget, setNoteBackTarget] = useState<ScreenKey>("patients");
  const [noteEntryMode, setNoteEntryMode] = useState<ComposerEntryMode>("capture");
  const [auditReturnEntryMode, setAuditReturnEntryMode] =
    useState<ComposerEntryMode>("review");
  const [noteInitialSource, setNoteInitialSource] = useState<DocumentationSource>("ai");
  const [voiceCaptureBackTarget, setVoiceCaptureBackTarget] =
    useState<ScreenKey>("start-session");
  const [startSessionBackTarget, setStartSessionBackTarget] =
    useState<ScreenKey>("patients");
  const [templateEditorBackTarget, setTemplateEditorBackTarget] =
    useState<ScreenKey>("template-library");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
  const [selectedExportContext, setSelectedExportContext] = useState<null | {
    patientSummary: string;
    sections: {
      subjective: string;
      objective: string;
      assessment: string;
      plan: string;
    };
  }>(null);
  const [exportShareSourceScreen, setExportShareSourceScreen] = useState<ScreenKey>("note");
  const deleteRecording = useDeleteRecording();
  const clinicId = profileQuery.data?.clinicId ?? "";
  const voiceCaptureBackLabel =
    voiceCaptureBackTarget === "note" ? "Back to note" : "Back to session setup";
  const previousAuthStatus = useRef(status);
  const statusBar = (
    // SDK 58 draws edge to edge: the bar is transparent over the app's own background.
    <StatusBar style="dark" />
  );
  const retryClinicContext = useCallback(() => {
    void profileQuery.refetch();
  }, [profileQuery.refetch]);
  const clearVoiceDraftState = useCallback(() => {
    setSelectedVoiceJobId("");
    setSelectedTranscriptText("");
    setSoapGenerationRequest(null);
  }, []);
  const [auditFromPreview, setAuditFromPreview] = useState(false);
  const returnFromAudit = useCallback(() => {
    if (auditFromPreview) {
      setAuditFromPreview(false);
      setScreen("read-only-preview");
      return;
    }
    setNoteEntryMode(auditReturnEntryMode);
    setScreen("note");
  }, [auditFromPreview, auditReturnEntryMode, setScreen]);

  const navigateTo = useCallback((key: MeridianDestinationKey) => {
    if (key === "calendar") {
      setScreen("calendar");
    } else if (key === "patients") {
      setScreen("patients");
    } else if (key === "profile") {
      setScreen("settings");
    }
  }, []);

  useEffect(() => {
    if (screen !== "patient-profile") setProfileNotice("");
  }, [screen]);

  useEffect(() => {
    if (status === "authenticated") {
      previousAuthStatus.current = status;
      setSessionExpired(false);
      setSignInNoticeText(null);
      clearSignUpDraft();
      setScreen("patients");
      return;
    }

    if (status === "loading") {
      previousAuthStatus.current = status;
      return;
    }

    if (previousAuthStatus.current !== "unauthenticated") {
      queryClient.clear();
      setSessionExpired(takeSessionExpired());
      setSignInNoticeText(takeSignInNotice());
    }
    previousAuthStatus.current = status;
    setScreen("patients");
    setAuthScreen("sign-in");
    setVerificationEmail("");
    setVerifyEmailBackTarget("sign-up");
    setSelectedPatientId("");
    setSelectedSessionId("");
    setResumeTarget(null);
    setCopyForwardDraft(null);
    setSelectedTemplateKey(null);
    setNoteInitialSource("ai");
    setSelectedVoiceJobId("");
    setSelectedTranscriptText("");
    setSelectedAppointmentId("");
    setSelectedExportContext(null);
  }, [status]);

  useEffect(() => {
    if (!selectedPatientId) return;
    if (screen === "note") {
      setResumeTarget({
        patientId: selectedPatientId,
        ...(selectedSessionId ? { sessionId: selectedSessionId } : {}),
      });
    } else if (screen === "patient-profile") {
      setResumeTarget({ patientId: selectedPatientId });
    }
  }, [screen, selectedPatientId, selectedSessionId]);

  useEffect(() => {
    if (status !== "authenticated") return;

    const backAction = () => {
      if (runBackGuard()) {
        return true;
      }
      if (screen === "voice-capture") {
        if (clinicId) {
          return false;
        }
        setScreen(voiceCaptureBackTarget);
        return true;
      }
      if (screen === "transcript-review") {
        if (clinicId) {
          return false;
        }
        setScreen(voiceCaptureBackTarget);
        return true;
      }
      if (screen === "new-appointment") {
        setChangeTimeAppointmentId("");
        setScreen(newAppointmentBackTarget);
        return true;
      }
      if (screen === "appointment-detail") {
        setScreen(appointmentDetailBackTarget);
        return true;
      }
      if (screen === "calendar") {
        setScreen("patients");
        return true;
      }
      if (screen === "export-share") {
        setScreen(exportShareSourceScreen);
        return true;
      }
      if (screen === "read-only-preview") {
        setScreen("patient-profile");
        return true;
      }
      if (screen === "note") {
        return false;
      }
      if (screen === "template-editor") {
        setScreen(templateEditorBackTarget);
        return true;
      }
      if (screen === "settings" || screen === "settings-password") {
        setScreen(screen === "settings-password" ? "settings" : "patients");
        return true;
      }
      if (screen === "start-session") {
        setScreen(startSessionBackTarget);
        return true;
      }
      if (screen === "template-library") {
        setScreen("start-session");
        return true;
      }
      if (screen === "audit") {
        returnFromAudit();
        return true;
      }
      if (screen === "patient-profile") {
        setScreen("patients");
        return true;
      }
      if (screen === "new-patient") {
        setScreen("patients");
        return true;
      }
      return false;
    };

    const subscription = BackHandler.addEventListener("hardwareBackPress", backAction);
    return () => subscription.remove();
  }, [status, screen, clinicId, exportShareSourceScreen, appointmentDetailBackTarget, newAppointmentBackTarget, noteBackTarget, returnFromAudit, startSessionBackTarget, templateEditorBackTarget, voiceCaptureBackTarget]);

  useEffect(() => {
    if (status !== "unauthenticated") return;

    const backAction = () => {
      if (authScreen === "sign-up" || authScreen === "forgot-password") {
        setAuthScreen("sign-in");
        return true;
      }
      if (authScreen === "verify-email-otp") {
        setAuthScreen(verifyEmailBackTarget);
        return true;
      }
      return false;
    };

    const subscription = BackHandler.addEventListener("hardwareBackPress", backAction);
    return () => subscription.remove();
  }, [authScreen, status, verifyEmailBackTarget]);

  if (status === "loading") {
    return (
      <>
        {statusBar}
        <View style={styles.loadingScreen}>
          <Text style={styles.loadingTitle}>Physio Note Finisher</Text>
          <Text style={styles.loadingText}>Restoring local session...</Text>
        </View>
      </>
    );
  }

  if (status !== "authenticated") {
    return (
      <>
        {statusBar}
        <ScrollView
          style={styles.authRoot}
          contentContainerStyle={[styles.authScreen, layout.isWide && styles.authScreenWide]}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.brandBlock}>
            <Text style={styles.appTitle}>Physio Note Finisher</Text>
            <Text style={styles.appSubtitle}>Secure clinical documentation workspace.</Text>
          </View>

          {authScreen === "sign-in" ? (
            <View style={styles.authCardStack}>
              <SignInScreen
                onSubmit={async (values) => {
                  try {
                    await signIn(values.email, values.password);
                  } catch (error) {
                    if (isEmailVerificationRequiredError(error)) {
                      setVerificationEmail(error.details.email);
                      setVerifyEmailBackTarget("sign-in");
                      setAuthScreen("verify-email-otp");
                      return;
                    }
                    throw error;
                  }
                }}
                onForgotPassword={() => setAuthScreen("forgot-password")}
                {...(signInNoticeText
                  ? { notice: signInNoticeText }
                  : sessionExpired
                  ? {
                      notice: hasOfflineWork()
                        ? "Your session ended. Sign in to continue. Your unsent notes are still on this phone."
                        : "Your session ended. Sign in to continue.",
                    }
                  : {})}
              />
              <MeridianButton
                label="Create Account"
                variant="secondary"
                onPress={() => setAuthScreen("sign-up")}
                testID="signin-create-account-button"
              />
            </View>
          ) : null}

          {authScreen === "sign-up" ? (
            <SignUpScreen
              onOtpRequired={(email) => {
                setVerificationEmail(email);
                setVerifyEmailBackTarget("sign-up");
                setAuthScreen("verify-email-otp");
              }}
              onBackToSignIn={() => setAuthScreen("sign-in")}
            />
          ) : null}

          {authScreen === "verify-email-otp" ? (
            <VerifyEmailOtpScreen
              email={verificationEmail}
              onVerified={(tokens) => applyTokens(tokens)}
              onBackToSignup={() => setAuthScreen(verifyEmailBackTarget)}
            />
          ) : null}

          {authScreen === "forgot-password" ? (
            <ForgotPasswordScreen
              onSuccess={() => {
                setSignInNoticeText("Password changed. Sign in with your new password.");
                setAuthScreen("sign-in");
              }}
              onBack={() => setAuthScreen("sign-in")}
            />
          ) : null}
        </ScrollView>
      </>
    );
  }

  const currentDestination: MeridianDestinationKey =
    screen === "calendar" ||
    screen === "new-appointment" ||
    screen === "appointment-detail"
      ? "calendar"
      : screen === "settings" || screen === "settings-password"
        ? "profile"
        : "patients";

  const shellTitle =
    screen === "start-session"
        ? "Start New Session"
        : screen === "template-library"
          ? "Select Template"
          : screen === "template-editor"
            ? (selectedTemplateId ? "Edit Template" : "Create Template")
            : screen === "voice-capture"
            ? "Audio Capture"
            : screen === "transcript-review"
              ? "Review Transcription"
              : screen === "note"
                ? "Manual SOAP note"
                : screen === "settings"
                  ? "Clinical Settings"
                  : screen === "settings-password"
                    ? "Change Password"
                    : screen === "calendar"
                      ? "Clinical Calendar"
                      : screen === "new-appointment"
                        ? "New Appointment"
                        : screen === "appointment-detail"
                          ? "Appointment"
                          : "Physio Note Finisher";

  const isTaskFocusedScreen =
     screen === "start-session" ||
     screen === "template-library" ||
     screen === "voice-capture" ||
     screen === "transcript-review" ||
     screen === "note" ||
     screen === "new-appointment" ||
     screen === "appointment-detail" ||
     screen === "audit" ||
     screen === "template-editor" ||
     screen === "settings-password" ||
     screen === "export-share" ||
     screen === "read-only-preview" ||
     screen === "new-patient";

  // On a tablet the list stays on the left and the record opens beside it,
  // so moving between patients (or visits) needs no Back.
  const patientsGroupActive = screen === "patients" || screen === "patient-profile";
  const patientsSplit = layout.isTwoPane && patientsGroupActive;
  const calendarGroupActive =
    screen === "calendar" || screen === "appointment-detail";
  const calendarSplit =
    layout.isTwoPane &&
    (screen === "calendar" ||
      (screen === "appointment-detail" && appointmentDetailBackTarget === "calendar"));
  const column = layout.isWide;

  return (
    <>
      {statusBar}
      <MeridianProtectedShell
        title={shellTitle}
        currentDestination={currentDestination}
        onNavigate={navigateTo}
        showTopBar={false}
        showBottomNav={!isTaskFocusedScreen || calendarSplit}
        navPlacement={layout.isWide ? "rail" : "bottom"}
      >
        <View style={styles.content}>
        <AppSyncOverlay />
        <View
          style={[
            styles.paneGroup,
            calendarSplit && styles.paneRow,
            !calendarGroupActive && styles.panelHidden,
          ]}
        >
        <ShellPanel
          active={screen === "calendar" || calendarSplit}
          persist
          column={column && !calendarSplit}
          {...(calendarSplit ? { width: layout.listPaneWidth } : {})}
        >
          <CalendarScreen
            isActive={screen === "calendar" || calendarSplit}
            focusDate={calendarFocusDate}
            {...(calendarSplit && screen === "appointment-detail"
              ? { selectedAppointmentId }
              : {})}
            onOpenAppointment={(appointmentId) => {
              setSelectedAppointmentId(appointmentId);
              setAppointmentDetailBackTarget("calendar");
              setScreen("appointment-detail");
            }}
            onNewAppointment={() => {
              setSelectedPatientId("");
              setSelectedAppointmentId("");
              setNewAppointmentBackTarget("calendar");
              setScreen("new-appointment");
            }}
          />
        </ShellPanel>

        {calendarSplit && screen === "calendar" ? (
          <DetailPlaceholder
            title="Select a visit"
            message="Choose a visit on the left to see its details here."
            testID="calendar-detail-empty-state"
          />
        ) : null}
        <ShellPanel active={screen === "appointment-detail"} column={column && !calendarSplit}>
          <AppointmentDetailScreen
            appointmentId={selectedAppointmentId}
            {...(calendarSplit ? {} : { onBack: () => setScreen(appointmentDetailBackTarget) })}
            onChangeTime={(appointmentId) => {
              setChangeTimeAppointmentId(appointmentId);
              setNewAppointmentBackTarget("appointment-detail");
              setScreen("new-appointment");
            }}
            onResumeDraft={(patientId, sessionId) => {
              clearVoiceDraftState();
              setSelectedPatientId(patientId);
              setSelectedSessionId(sessionId);
              setSelectedTemplateKey(null);
              setNoteEntryMode("review");
              setNoteInitialSource("ai");
              setNoteBackTarget("appointment-detail");
              setScreen("note");
            }}
            onStartSession={(patientId, sessionId) => {
              clearVoiceDraftState();
              setSelectedPatientId(patientId);
              setSelectedSessionId(sessionId);
              setSelectedTemplateKey(null);
              setNoteEntryMode("capture");
              setNoteInitialSource("ai");
              setStartSessionBackTarget("appointment-detail");
              setScreen("start-session");
            }}
          />
        </ShellPanel>

        </View>

        <ShellPanel active={screen === "new-appointment"} column={column}>
          {changeTimeAppointmentId ? (
            <ChangeTimeScreen
              appointmentId={changeTimeAppointmentId}
              onBack={() => {
                setChangeTimeAppointmentId("");
                setScreen("appointment-detail");
              }}
              onSaved={(scheduledAt) => {
                setCalendarFocusDate(scheduledAt);
                setChangeTimeAppointmentId("");
                setScreen("appointment-detail");
              }}
            />
          ) : (
            <NewAppointmentScreen
              {...(selectedPatientId ? { prefillPatientId: selectedPatientId } : {})}
              onBack={() => setScreen(newAppointmentBackTarget)}
              onCreated={(appointmentId, scheduledAt) => {
                setCalendarFocusDate(scheduledAt);
                setSelectedAppointmentId(appointmentId);
                setAppointmentDetailBackTarget(newAppointmentBackTarget);
                setScreen("appointment-detail");
              }}
            />
          )}
        </ShellPanel>

        <View
          style={[
            styles.paneGroup,
            patientsSplit && styles.paneRow,
            !patientsGroupActive && styles.panelHidden,
          ]}
        >
        <ShellPanel
          active={screen === "patients" || patientsSplit}
          persist
          column={column && !patientsSplit}
          {...(patientsSplit ? { width: layout.listPaneWidth } : {})}
        >
          <PatientListScreen
            resetToken={patientListResetToken}
            {...(!patientsSplit && resumeTarget ? { resume: resumeTarget } : {})}
            isActive={screen === "patients" || patientsSplit}
            {...(patientsSplit && screen === "patient-profile"
              ? { selectedPatientId }
              : {})}
            onAddPatient={() => {
              setSelectedSessionId("");
              setSelectedTemplateKey(null);
              setScreen("new-patient");
            }}
            onOpenWaitingNote={(patientId, sessionId) => {
              clearVoiceDraftState();
              setSelectedPatientId(patientId);
              setSelectedSessionId(sessionId ?? "");
              setSelectedTemplateKey(null);
              setNoteEntryMode("review");
              setNoteInitialSource(sessionId ? "ai" : "manual");
              setNoteBackTarget("patients");
              setScreen("note");
            }}
            onOpenPatient={(patientId) => {
              setSelectedPatientId(patientId);
              setSelectedSessionId("");
              setSelectedTemplateKey(null);
              setScreen("patient-profile");
            }}
          />
        </ShellPanel>

        {patientsSplit && screen === "patients" ? (
          <DetailPlaceholder
            title="Select a patient"
            message="Choose a patient on the left to see their profile here."
            testID="patients-detail-empty-state"
          />
        ) : null}
        <ShellPanel active={screen === "patient-profile"} column={column && !patientsSplit}>
          <PatientProfileScreen
            patientId={selectedPatientId}
            clinicId={clinicId}
            notice={profileNotice}
            {...(patientsSplit ? {} : { onBack: () => setScreen("patients") })}
            onDeleted={() => {
              setPatientListResetToken((token) => token + 1);
              setResumeTarget(null);
              setScreen("patients");
            }}
            onStartNewSession={(patientId) => {
              clearVoiceDraftState();
              setSelectedPatientId(patientId);
              setSelectedSessionId("");
              setSelectedTemplateKey(null);
              setNoteEntryMode("capture");
              setNoteInitialSource("ai");
              setStartSessionBackTarget("patient-profile");
              setScreen("start-session");
            }}
            onOpenSession={(patientId, sessionId) => {
              clearVoiceDraftState();
              setSelectedPatientId(patientId);
              setSelectedSessionId(sessionId);
              setSelectedTemplateKey(null);
              setNoteEntryMode("review");
              setNoteInitialSource("ai");
              setNoteBackTarget("patient-profile");
              setScreen("note");
            }}
            onOpenFinalizedRecord={(patientId, sessionId) => {
              setSelectedPatientId(patientId);
              setSelectedSessionId(sessionId);
              setScreen("read-only-preview");
            }}
            onCreateAppointment={(patientId) => {
              setSelectedPatientId(patientId);
              setSelectedAppointmentId("");
              setNewAppointmentBackTarget("patient-profile");
              setScreen("new-appointment");
            }}
          />
        </ShellPanel>

        </View>

        <ShellPanel active={screen === "new-patient"} column={column}>
          <CreatePatientScreen
            onBack={() => setScreen("patients")}
            onCreated={(patientId) => {
              setSelectedPatientId(patientId);
              setSelectedSessionId("");
              setSelectedTemplateKey(null);
              setScreen("patient-profile");
            }}
          />
        </ShellPanel>

        <ShellPanel active={screen === "start-session"} column={column}>
          <StartSessionScreen
            patientId={selectedPatientId}
            onBack={() => setScreen(startSessionBackTarget)}
            onResumeDraft={(patientId, sessionId) => {
              clearVoiceDraftState();
              setSelectedPatientId(patientId);
              setSelectedSessionId(sessionId);
              setSelectedTemplateKey(null);
              setNoteEntryMode("review");
              setNoteInitialSource("ai");
              setNoteBackTarget("patient-profile");
              setScreen("note");
            }}
            onStartFromLastVisit={startNoteFromLastVisit}
            onStartBlank={(patientId) => {
              clearVoiceDraftState();
              setSelectedPatientId(patientId);
              setSelectedTemplateKey(null);
              setNoteEntryMode("capture");
              setNoteInitialSource("ai");
              setVoiceCaptureBackTarget("start-session");
              setScreen("voice-capture");
            }}
            onStartManual={(patientId) => {
              clearVoiceDraftState();
              setSelectedPatientId(patientId);
              setSelectedTemplateKey(null);
              setNoteEntryMode("review");
              setNoteInitialSource("manual");
              setNoteBackTarget("start-session");
              setScreen("note");
            }}
            onUseTemplate={(patientId, templateKey) => {
              clearVoiceDraftState();
              setSelectedPatientId(patientId);
              setSelectedTemplateKey(templateKey);
              setNoteEntryMode("review");
              setNoteInitialSource("template");
              setNoteBackTarget("start-session");
              setScreen("note");
            }}
            onOpenTemplateLibrary={(patientId) => {
              clearVoiceDraftState();
              setSelectedPatientId(patientId);
              setScreen("template-library");
            }}
          />
        </ShellPanel>

        <ShellPanel active={screen === "template-library"} column={column}>
          <TemplateLibraryScreen
            patientId={selectedPatientId}
            onBack={() => setScreen("start-session")}
            onStartBlank={(patientId) => {
              clearVoiceDraftState();
              setSelectedPatientId(patientId);
              setSelectedTemplateKey(null);
              setNoteEntryMode("capture");
              setNoteInitialSource("ai");
              setNoteBackTarget("template-library");
              setScreen("note");
            }}
            onUseTemplate={(patientId, templateKey) => {
              clearVoiceDraftState();
              setSelectedPatientId(patientId);
              setSelectedTemplateKey(templateKey);
              setNoteEntryMode("review");
              setNoteInitialSource("template");
              setNoteBackTarget("template-library");
              setScreen("note");
            }}
            onAddTemplate={() => {
              setSelectedTemplateId("");
              setTemplateEditorBackTarget("template-library");
              setScreen("template-editor");
            }}
            onEditTemplate={(templateId) => {
              setSelectedTemplateId(templateId);
              setTemplateEditorBackTarget("template-library");
              setScreen("template-editor");
            }}
          />
        </ShellPanel>

        <ShellPanel active={screen === "template-editor"} column={column}>
          <TemplateEditorScreen
            templateId={selectedTemplateId || undefined}
            onBack={() => setScreen(templateEditorBackTarget)}
          />
        </ShellPanel>

        <ShellPanel active={screen === "voice-capture"} column={column}>
          {clinicId ? (
            <VoiceCaptureScreen
              clinicId={clinicId}
              patientId={selectedPatientId}
              onBack={() => setScreen(voiceCaptureBackTarget)}
              onUploadComplete={(result: VoiceUploadCompleteResponse) => {
                setSelectedVoiceJobId(result.transcriptionJobId ?? "");
                setSelectedTranscriptText("");
                setScreen("transcript-review");
              }}
            />
          ) : (
            <MissingClinicState
              isLoading={profileQuery.isLoading}
              isError={profileQuery.isError}
              onRetry={retryClinicContext}
              onBack={() => setScreen(voiceCaptureBackTarget)}
              backLabel={voiceCaptureBackLabel}
            />
          )}
        </ShellPanel>

        <ShellPanel active={screen === "transcript-review"} column={column}>
          {clinicId ? (
            <TranscriptReviewScreen
              clinicId={clinicId}
              jobId={selectedVoiceJobId}
              onBack={() => {
                setProfileNotice("Your recap is saved as a draft.");
                setScreen("patient-profile");
              }}
              onGenerateSoap={(transcriptText) => {
                setSelectedTranscriptText(transcriptText);
                setSoapGenerationRequest({
                  id: `${selectedVoiceJobId}:${Date.now()}`,
                  transcriptText,
                });
                // After the voice workflow opens the note, Back should leave the
                // review flow rather than bounce back into the review screen.
                setNoteBackTarget("patient-profile");
                setNoteEntryMode("capture");
                setNoteInitialSource("ai");
                setScreen("note");
              }}
              onDeleteRecording={() => {
                deleteRecording
                  .mutateAsync({ jobId: selectedVoiceJobId })
                  .then(() => {
                    setSelectedVoiceJobId("");
                    setSelectedTranscriptText("");
                    setScreen("voice-capture");
                  })
                  .catch(() => {
                    // Error handled by hook
                  });
              }}
            />
          ) : (
            <MissingClinicState
              isLoading={profileQuery.isLoading}
              isError={profileQuery.isError}
              onRetry={retryClinicContext}
              onBack={() => setScreen(voiceCaptureBackTarget)}
              backLabel={voiceCaptureBackLabel}
            />
          )}
        </ShellPanel>

        <ShellPanel active={screen === "note"} column={column}>
          <ManualSoapComposerScreen
            initialPatientId={selectedPatientId}
            initialSessionId={selectedSessionId}
            initialEntryMode={noteEntryMode}
            initialSource={noteInitialSource}
            initialTemplateKey={selectedTemplateKey}
            initialTranscriptText={selectedTranscriptText}
            {...(copyForwardDraft
              ? {
                  copyForwardScaffold: copyForwardDraft.scaffold,
                  copyForwardToken: copyForwardDraft.token,
                }
              : {})}
            {...(soapGenerationRequest ? { soapGenerationRequest } : {})}
            onCopyForwardScaffoldHandled={(token) => {
              setCopyForwardDraft((current) =>
                current?.token === token ? null : current,
              );
            }}
            onSoapGenerationRequestHandled={(requestId) => {
              setSoapGenerationRequest((current) =>
                current?.id === requestId ? null : current,
              );
            }}
            onBack={() => setScreen(noteBackTarget)}
            onStartVoiceCapture={() => {
              setNoteInitialSource(selectedTemplateKey ? "template" : "ai");
              setVoiceCaptureBackTarget("note");
              setScreen("voice-capture");
            }}
            onOpenExportShare={(input) => {
              setSelectedPatientId(input.patientId);
              setSelectedSessionId(input.sessionId);
              setSelectedExportContext({
                patientSummary: input.patientSummary,
                sections: input.sections,
              });
              setExportShareSourceScreen("note");
              setScreen("export-share");
            }}
            onViewHistory={(sessionId) => {
              setSelectedSessionId(sessionId);
              setAuditReturnEntryMode("finish");
              setScreen("audit");
            }}
          />
        </ShellPanel>

        <ShellPanel active={screen === "audit"} column={column}>
          <AuditHistoryScreen
            sessionId={selectedSessionId}
            onBack={returnFromAudit}
          />
        </ShellPanel>

        <ShellPanel active={screen === "read-only-preview"} column={column}>
          <ReadOnlyNotePreviewScreen
            patientId={selectedPatientId}
            sessionId={selectedSessionId}
            onBack={() => setScreen("patient-profile")}
            onCreateNewDraftFromSession={(seed) => startNoteFromLastVisit(selectedPatientId, seed)}
            onViewHistory={(sessionId) => {
              setSelectedSessionId(sessionId);
              setAuditFromPreview(true);
              setScreen("audit");
            }}
            onOpenExportShare={(input) => {
              setSelectedPatientId(input.patientId);
              setSelectedSessionId(input.sessionId);
              setSelectedExportContext({
                patientSummary: input.patientSummary,
                sections: input.sections,
              });
              setExportShareSourceScreen("read-only-preview");
              setScreen("export-share");
            }}
          />
        </ShellPanel>

        <ShellPanel active={screen === "export-share"} column={column}>
          {clinicId ? (
            <ExportShareScreen
              patientId={selectedPatientId}
              sessionId={selectedSessionId}
              clinicId={clinicId}
              noteStatus="finalized"
              {...(selectedExportContext?.patientSummary
                ? { patientSummary: selectedExportContext.patientSummary }
                : {})}
              {...(selectedExportContext?.sections
                ? { sections: selectedExportContext.sections }
                : {})}
              onBack={() => setScreen(exportShareSourceScreen)}
            />
          ) : (
            <MissingClinicState
              isLoading={profileQuery.isLoading}
              isError={profileQuery.isError}
              onRetry={retryClinicContext}
              onBack={() => setScreen(exportShareSourceScreen)}
              backLabel={
                exportShareSourceScreen === "read-only-preview"
                  ? "Back to note preview"
                  : "Back to note"
              }
            />
          )}
        </ShellPanel>

        <ShellPanel active={screen === "settings"} column={column}>
          <ClinicalSettingsScreen
            onOpenPasswordChange={() => setScreen("settings-password")}
          />
        </ShellPanel>

        <ShellPanel active={screen === "settings-password"} column={column}>
          <PasswordChangeScreen onBack={() => setScreen("settings")} />
        </ShellPanel>
        </View>
      </MeridianProtectedShell>
    </>
  );
}

export default function App(): React.JSX.Element {
  const sessionManager = useMemo(() => createSessionManager(), []);

  useEffect(() => {
    try {
      if (!SecureStore || typeof SecureStore.setItemAsync !== "function") {
        // eslint-disable-next-line no-console
        console.warn(
          "[App] SecureStore is not available. Session persistence will be degraded across app restarts.",
        );
      }
    } catch {
      // eslint-disable-next-line no-console
      console.warn(
        "[App] SecureStore initialization failed. Session persistence will be degraded across app restarts.",
      );
    }
  }, []);

  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <MeridianProvider>
            <AuthProvider sessionManager={sessionManager} secureStore={SecureStore}>
              <AppShell />
            </AuthProvider>
          </MeridianProvider>
        </QueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  appScreen: {
    flex: 1,
    backgroundColor: meridian.color.background,
  },
  loadingScreen: {
    flex: 1,
    backgroundColor: meridian.color.background,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 10,
  },
  loadingTitle: {
    color: meridian.color.text,
    fontSize: 28,
    fontWeight: "600",
    letterSpacing: 0,
    textAlign: "center",
  },
  loadingText: {
    color: meridian.color.textSubtle,
    fontSize: 15,
    textAlign: "center",
  },
  clinicStateActions: {
    width: "100%",
    gap: 10,
    marginTop: 8,
  },
  authRoot: {
    flex: 1,
    backgroundColor: meridian.color.background,
  },
  authScreen: {
    flexGrow: 1,
    padding: 20,
    gap: 16,
    backgroundColor: meridian.color.background,
  },
  authScreenWide: {
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    // Top-aligned, not centred: in landscape the keyboard covers the lower
    // half and the password field must stay above it.
    paddingTop: 48,
  },
  authCardStack: {
    gap: 8,
  },
  brandBlock: {
    gap: 8,
    paddingTop: 12,
  },
  appTitle: {
    color: meridian.color.text,
    fontSize: 30,
    fontWeight: "600",
    letterSpacing: 0,
  },
  appSubtitle: {
    color: meridian.color.textSubtle,
    fontSize: 15,
    lineHeight: 21,
  },
  content: {
    flex: 1,
  },
  panel: {
    flex: 1,
  },
  paneGroup: {
    flex: 1,
  },
  paneRow: {
    flexDirection: "row",
  },
  listPane: {
    flex: 0,
    borderRightColor: meridian.color.border,
    borderRightWidth: 1,
  },
  readingColumn: {
    flex: 1,
    width: "100%",
    maxWidth: READING_MAX_WIDTH,
    alignSelf: "center",
  },
  detailPlaceholder: {
    flex: 1,
    justifyContent: "center",
    padding: meridian.spacing.lg,
  },
  panelHidden: {
    display: "none",
  },
});
