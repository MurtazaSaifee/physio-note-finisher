import { useWindowDimensions } from "react-native";

// Window widths in dp. A phone in portrait is about 360-430 wide; the
// SM-X210 tablet is 800 in portrait and 1280 in landscape.
export const WIDE_LAYOUT_MIN_WIDTH = 600;
export const TWO_PANE_MIN_WIDTH = 760;
export const NAV_RAIL_WIDTH = 80;
// Lines longer than this are hard to read, so single-pane screens on a
// tablet sit in a centred column of at most this width.
export const READING_MAX_WIDTH = 760;

export type AdaptiveLayout = {
  /** Side navigation rail and centred reading column. */
  isWide: boolean;
  /** List and detail side by side (patients, calendar). */
  isTwoPane: boolean;
  /** Width of the list pane when two panes are shown. */
  listPaneWidth: number;
};

export function getAdaptiveLayout(windowWidth: number): AdaptiveLayout {
  const isWide = windowWidth >= WIDE_LAYOUT_MIN_WIDTH;
  const contentWidth = isWide ? windowWidth - NAV_RAIL_WIDTH : windowWidth;
  return {
    isWide,
    isTwoPane: windowWidth >= TWO_PANE_MIN_WIDTH,
    listPaneWidth: Math.round(Math.min(380, Math.max(300, contentWidth * 0.38))),
  };
}

export function useAdaptiveLayout(): AdaptiveLayout {
  return getAdaptiveLayout(useWindowDimensions().width);
}
