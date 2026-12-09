import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import App from "./App";
import { loadRuntime } from "./lib/runtime";
import "./styles.css";

// DB_MODE, USER_EMAIL and the public Supabase values come from /couchpilot.json before anything renders.
void loadRuntime().then(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StrictMode>,
  );
});
