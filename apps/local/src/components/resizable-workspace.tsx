import {
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type LayoutStorage, useDefaultLayout } from "react-resizable-panels";
import { DetailDrawerContext } from "@/lib/detail-drawer.ts";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer.tsx";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable.tsx";

type ResizableWorkspaceProps = {
  list: ReactNode;
  children: ReactNode;
  storageKey: string;
  listLabel: string;
};

const MIN_LIST_WIDTH = 256;
const MAX_LIST_WIDTH = 640;
const MIN_INSPECTOR_WIDTH = 320;
/** Matches Tailwind's `md` breakpoint; narrower windows stack the list above the inspector. */
const WIDE_QUERY = "(min-width: 48rem)";
/** Below Tailwind's `sm` breakpoint the list fills the screen and details open in a bottom drawer. */
const PHONE_QUERY = "(max-width: 39.99rem)";

/** A browser storage policy must not break the workspace, so storage errors are ignored. */
const layoutStorage: LayoutStorage = {
  getItem(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Resizing still works for the current view.
    }
  },
};

/** jsdom has no matchMedia, so a missing one counts as a wide window. */
function wideQuery(): MediaQueryList | undefined {
  return typeof window.matchMedia === "function"
    ? window.matchMedia(WIDE_QUERY)
    : undefined;
}

function subscribeToWide(onChange: () => void) {
  const query = wideQuery();
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

function isWide() {
  return wideQuery()?.matches ?? true;
}

function phoneQuery(): MediaQueryList | undefined {
  return typeof window.matchMedia === "function"
    ? window.matchMedia(PHONE_QUERY)
    : undefined;
}

function subscribeToPhone(onChange: () => void) {
  const query = phoneQuery();
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

function isPhone() {
  return phoneQuery()?.matches ?? false;
}

/** Keep the inspector readable while allowing each list's width to follow the user. */
export function ResizableWorkspace({
  list,
  children,
  storageKey,
  listLabel,
}: ResizableWorkspaceProps) {
  const container = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const sharedDrawer = useContext(DetailDrawerContext);
  const [localDetailOpen, setLocalDetailOpen] = useState(false);
  const detailOpen = sharedDrawer?.open ?? localDetailOpen;
  const setDetailOpen = sharedDrawer?.setOpen ?? setLocalDetailOpen;
  const phoneList = useRef<HTMLElement>(null);
  const wide = useSyncExternalStore(subscribeToWide, isWide);
  const phone = useSyncExternalStore(subscribeToPhone, isPhone);
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: storageKey,
    onlySaveAfterUserInteractions: true,
    storage: layoutStorage,
  });
  // jsdom reports a 0 width, so treat an unmeasured container as wide.
  const sideBySide =
    wide &&
    (containerWidth === 0 ||
      containerWidth >= MIN_LIST_WIDTH + MIN_INSPECTOR_WIDTH);

  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () =>
      setContainerWidth(element.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    // Picking a row opens its detail. Rows mark themselves with
    // data-opens-detail; Enter and Space on a row button fire click too.
    const element = phoneList.current;
    if (!element) return;
    const open = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("[data-opens-detail]")
      )
        setDetailOpen(true);
    };
    element.addEventListener("click", open);
    return () => element.removeEventListener("click", open);
  }, [sideBySide, phone, setDetailOpen]);

  return (
    <div
      ref={container}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {sideBySide ? (
        <ResizablePanelGroup
          id={storageKey}
          orientation="horizontal"
          defaultLayout={defaultLayout}
          onLayoutChanged={onLayoutChanged}
          className="min-h-0 min-w-0 flex-1"
        >
          <ResizablePanel
            id="list"
            defaultSize="40%"
            minSize={`${MIN_LIST_WIDTH}px`}
            maxSize={`${MAX_LIST_WIDTH}px`}
          >
            <aside
              aria-label={listLabel}
              className="flex h-full min-h-0 flex-col overflow-hidden bg-muted/30"
            >
              {list}
            </aside>
          </ResizablePanel>
          <ResizableHandle withHandle aria-label={`Resize ${listLabel}`} />
          <ResizablePanel id="inspector" minSize={`${MIN_INSPECTOR_WIDTH}px`}>
            <div className="flex h-full min-h-0 min-w-0 flex-col overflow-auto bg-card">
              {children}
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : phone ? (
        <>
          <aside
            ref={phoneList}
            aria-label={listLabel}
            className="flex min-h-0 w-full flex-1 flex-col overflow-hidden bg-muted/30"
          >
            {list}
          </aside>
          <Drawer open={detailOpen} onOpenChange={setDetailOpen}>
            <DrawerContent aria-label="Details">
              <DrawerTitle className="sr-only">Details</DrawerTitle>
              <DrawerDescription className="sr-only">
                Swipe down or press Escape to go back to the list.
              </DrawerDescription>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
                {children}
              </div>
            </DrawerContent>
          </Drawer>
        </>
      ) : (
        <>
          <aside
            aria-label={listLabel}
            className="flex h-[45%] min-h-44 w-full shrink-0 flex-col overflow-hidden border-b border-border bg-muted/30"
          >
            {list}
          </aside>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto bg-card">
            {children}
          </div>
        </>
      )}
    </div>
  );
}
