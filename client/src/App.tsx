import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { lazy, Suspense, useEffect, useState } from "react";
import { Route, Routes, useLocation } from "react-router";
import { Toaster } from "./components/chrome";
import { CommandPalette } from "./components/CommandPalette";
import { JobDrawer } from "./components/JobDrawer";
import { Shell } from "./components/Shell";
import { Skeleton } from "./components/ui";
import { StoreProvider, useStore } from "./data/store";
import Gate from "./pages/Gate";

const Cockpit = lazy(() => import("./pages/Cockpit"));
const Triage = lazy(() => import("./pages/Triage"));
const Jobs = lazy(() => import("./pages/Jobs"));
const Applications = lazy(() => import("./pages/Applications"));
const Constellation = lazy(() => import("./pages/Constellation"));
const Copilot = lazy(() => import("./pages/Copilot"));
const Settings = lazy(() => import("./pages/Settings"));
const Config = lazy(() => import("./pages/Config"));

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <StoreProvider>
        <Root />
        <Toaster />
      </StoreProvider>
    </MotionConfig>
  );
}

function Root() {
  const { source, auth } = useStore();
  const location = useLocation();
  const [palette, setPalette] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      // Typing "/" in a field types a slash; everywhere else it opens the palette.
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      e.preventDefault();
      setPalette(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // A live connection that is not usable yet (signed out, not a member, migration missing) gets the gate.
  // Settings and Config stay reachable so the connection and the config can be fixed.
  if (source === "live" && auth !== "ready" && location.pathname !== "/settings" && location.pathname !== "/config") return <Gate />;

  return (
    <>
      <Shell onCommand={() => setPalette(true)}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={location.pathname}
            initial={{ opacity: 0, y: 10, filter: "blur(4px)" }}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            exit={{ opacity: 0, y: -6, filter: "blur(2px)", transition: { duration: 0.15 } }}
            transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
          >
            <Suspense fallback={<PageFallback />}>
              <Routes location={location}>
                <Route path="/" element={<Cockpit />} />
                <Route path="/triage" element={<Triage />} />
                <Route path="/jobs" element={<Jobs />} />
                <Route path="/applications" element={<Applications />} />
                <Route path="/constellation" element={<Constellation />} />
                <Route path="/copilot" element={<Copilot />} />
                <Route path="/config" element={<Config />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="*" element={<Cockpit />} />
              </Routes>
            </Suspense>
          </motion.div>
        </AnimatePresence>
      </Shell>
      <JobDrawer />
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </>
  );
}

function PageFallback() {
  return (
    <div className="space-y-4 pt-4">
      <Skeleton className="h-10 w-80" />
      <Skeleton className="h-64 rounded-2xl" />
    </div>
  );
}
