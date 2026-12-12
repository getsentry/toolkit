import { useSyncExternalStore } from "react";

/**
 * Below Tailwind's `sm` breakpoint. Phones get bottom sheets instead of
 * popovers, and details open in a bottom drawer.
 */
const PHONE_QUERY = "(max-width: 39.99rem)";

/** jsdom has no matchMedia, so a missing one counts as a wider screen. */
function phoneQuery(): MediaQueryList | undefined {
  return typeof window.matchMedia === "function"
    ? window.matchMedia(PHONE_QUERY)
    : undefined;
}

function subscribe(onChange: () => void) {
  const query = phoneQuery();
  if (!query) return () => undefined;
  // Safari before 14 only has the older addListener API.
  if (typeof query.addEventListener !== "function") {
    query.addListener(onChange);
    return () => query.removeListener(onChange);
  }
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function isPhone() {
  return phoneQuery()?.matches ?? false;
}

/** Server rendering has no screen, so it renders the wider layout. */
function serverIsPhone() {
  return false;
}

export function usePhone(): boolean {
  return useSyncExternalStore(subscribe, isPhone, serverIsPhone);
}
