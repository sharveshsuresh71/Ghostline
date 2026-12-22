import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ClerkProvider } from "@clerk/clerk-react";
import "./index.css";
import { App } from "./App";
import { ClerkSessionBridge } from "./components/ClerkSessionBridge";
import { clerkEnabled } from "./lib/auth";

const publishableKey = String(import.meta.env["VITE_CLERK_PUBLISHABLE_KEY"] ?? "");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {clerkEnabled() ? (
      <ClerkProvider publishableKey={publishableKey} afterSignOutUrl="/sign-in">
        <ClerkSessionBridge />
        <App />
      </ClerkProvider>
    ) : (
      <App />
    )}
  </StrictMode>,
);
