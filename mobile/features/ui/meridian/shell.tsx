import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, Pressable, Keyboard } from 'react-native';
import { CalendarDays, UsersRound, CircleUserRound } from 'lucide-react-native';
import { meridian } from './tokens';
import { typography } from './typography';
import { MeridianActionSurface } from './primitives';
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NAV_RAIL_WIDTH } from './layout';

export type MeridianDestinationKey =
  | "calendar"
  | "patients"
  | "profile";

export type MeridianNavPlacement = "bottom" | "rail";

export type MeridianDestination = {
  key: MeridianDestinationKey;
  label: "Calendar" | "Patients" | "Profile";
  state: "working" | "inert";
};

export const DESTINATIONS: MeridianDestination[] = [
  { key: "patients", label: "Patients", state: "working" },
  { key: "calendar", label: "Calendar", state: "working" },
  { key: "profile", label: "Profile", state: "working" },
];

export function MeridianTopAppBar({ title }: { title: string }) {
  return (
    <View style={styles.topAppBar}>
      <Text style={styles.topAppBarTitle}>{title}</Text>
    </View>
  );
}

function NavIcon({ destination, color }: { destination: MeridianDestinationKey; color: string }) {
  switch (destination) {
    case 'calendar': return <CalendarDays color={color} size={24} />;
    case 'patients': return <UsersRound color={color} size={24} />;
    case 'profile': return <CircleUserRound color={color} size={24} />;
  }
}

function NavItems({
  currentDestination,
  onNavigate,
  placement,
}: {
  currentDestination: MeridianDestinationKey;
  onNavigate: (key: MeridianDestinationKey) => void;
  placement: MeridianNavPlacement;
}) {
  return (
    <>
      {DESTINATIONS.map((dest) => {
        const isActive = currentDestination === dest.key;
        const color = isActive ? meridian.color.primary : meridian.color.textSubtle;

        return (
          <Pressable
            key={dest.key}
            onPress={() => onNavigate(dest.key)}
            disabled={dest.state === 'inert'}
            focusable={dest.state === 'working'}
            accessibilityRole="button"
            accessibilityLabel={dest.label}
            accessibilityState={{ disabled: dest.state === 'inert', selected: isActive }}
            // The same ids in both placements keep the end-to-end tests device independent.
            testID={`bottom-nav-${dest.key}`}
            style={({ pressed }) => [
              styles.navItem,
              placement === 'rail' && styles.railItem,
              pressed && styles.navItemPressed,
            ]}
          >
            <View style={[styles.iconContainer, isActive && styles.iconActive]}>
              <NavIcon destination={dest.key} color={color} />
            </View>
            <Text style={[typography.label, { color, fontSize: placement === 'rail' ? 12 : 10, marginTop: 4 }]}>{dest.label}</Text>
          </Pressable>
        );
      })}
    </>
  );
}

function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return visible;
}

export function MeridianBottomNav({ currentDestination, onNavigate }: { currentDestination: MeridianDestinationKey, onNavigate: (key: MeridianDestinationKey) => void }) {
  const insets = useSafeAreaInsets();
  // The bar would otherwise ride up and show through the keys.
  if (useKeyboardVisible()) {
    return null;
  }
  return (
    <View style={[styles.dockContainer, { paddingBottom: meridian.spacing.sm + insets.bottom }]}>
      <NavItems currentDestination={currentDestination} onNavigate={onNavigate} placement="bottom" />
    </View>
  );
}

/** Side rail for tablets: frees the vertical space a bottom bar would take in landscape. */
export function MeridianNavRail({ currentDestination, onNavigate }: { currentDestination: MeridianDestinationKey, onNavigate: (key: MeridianDestinationKey) => void }) {
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.railContainer,
        { paddingTop: meridian.spacing.lg + insets.top, paddingLeft: insets.left, width: NAV_RAIL_WIDTH + insets.left },
      ]}
    >
      <NavItems currentDestination={currentDestination} onNavigate={onNavigate} placement="rail" />
    </View>
  );
}

export function MeridianProtectedShell({
  children,
  currentDestination,
  onNavigate,
  title,
  showTopBar = true,
  showBottomNav = true,
  navPlacement = "bottom",
}: {
  children: React.ReactNode;
  currentDestination: MeridianDestinationKey;
  onNavigate: (key: MeridianDestinationKey) => void;
  title: string;
  showTopBar?: boolean;
  showBottomNav?: boolean;
  navPlacement?: MeridianNavPlacement;
}) {
  const dest = DESTINATIONS.find(d => d.key === currentDestination);
  const content = (
    <View style={styles.content}>
      {dest?.state === 'inert' ? (
         <View style={{ padding: 16 }}>
           <MeridianActionSurface title={dest.label} disabled={true} />
         </View>
      ) : children}
    </View>
  );

  if (navPlacement === "rail") {
    return (
      <View style={[styles.shell, styles.shellRow]}>
        {showBottomNav ? (
          <MeridianNavRail currentDestination={currentDestination} onNavigate={onNavigate} />
        ) : null}
        <View style={styles.railContent}>
          {showTopBar ? <MeridianTopAppBar title={title} /> : null}
          {content}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.shell}>
      {showTopBar ? <MeridianTopAppBar title={title} /> : null}
      {content}
      {showBottomNav ? (
        <MeridianBottomNav currentDestination={currentDestination} onNavigate={onNavigate} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  shell: {
    flex: 1,
    backgroundColor: meridian.color.background,
  },
  topAppBar: {
    paddingHorizontal: meridian.spacing.lg,
    paddingVertical: meridian.spacing.md,
    backgroundColor: meridian.color.background,
    borderBottomColor: meridian.color.border,
    borderBottomWidth: 1,
  },
  topAppBarTitle: {
    ...typography.heading,
  },
  shellRow: {
    flexDirection: 'row',
  },
  railContent: {
    flex: 1,
  },
  content: {
    flex: 1,
    paddingTop: meridian.spacing.md,
  },
  railContainer: {
    alignItems: 'center',
    gap: meridian.spacing.md,
    backgroundColor: meridian.color.background,
    borderRightColor: meridian.color.border,
    borderRightWidth: 1,
  },
  railItem: {
    width: 72,
    minHeight: 56,
  },
  dockContainer: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    backgroundColor: meridian.color.background,
    borderTopLeftRadius: 0,
    borderTopRightRadius: 0,
    borderTopColor: meridian.color.border,
    borderTopWidth: 1,
    marginHorizontal: 0,
    marginTop: meridian.spacing.md,
    marginBottom: 0,
    padding: meridian.spacing.sm,
    paddingHorizontal: meridian.spacing.md,
  },
  navItem: {
    minWidth: 64,
    minHeight: meridian.touchTarget.hit,
    alignItems: 'center',
    justifyContent: 'center',
    padding: meridian.spacing.xs,
  },
  navItemPressed: {
    opacity: 0.72,
  },
  iconContainer: {
    padding: 6,
    borderRadius: meridian.radius.control,
  },
  iconActive: {
    backgroundColor: meridian.color.primarySoft,
  }
});
