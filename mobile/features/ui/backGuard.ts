import { useEffect } from "react";

// A screen with unsaved edits (or an inner step) registers a guard. The app's
// Android Back handler asks it first; the guard returns true when it handled
// the press, for example by opening a Discard dialog.
let activeGuard: (() => boolean) | null = null;

export function runBackGuard(): boolean {
  return activeGuard ? activeGuard() : false;
}

export function useBackGuard(guard: (() => boolean) | null): void {
  useEffect(() => {
    if (!guard) return undefined;
    activeGuard = guard;
    return () => {
      if (activeGuard === guard) activeGuard = null;
    };
  }, [guard]);
}
