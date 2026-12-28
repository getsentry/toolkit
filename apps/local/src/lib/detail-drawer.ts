import { createContext } from "react";

/**
 * Whether the phone detail drawer is open. The app owns it, so a selection
 * made outside the list, such as from search, can open the drawer too.
 */
export const DetailDrawerContext = createContext<
  { open: boolean; setOpen: (open: boolean) => void } | undefined
>(undefined);
