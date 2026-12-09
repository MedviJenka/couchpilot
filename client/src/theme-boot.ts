// Runs before React so the first paint already has the right theme (no light flash on a dark-first app).
import { applyTheme, readPrefs } from "./lib/prefs";

applyTheme(readPrefs().theme);
