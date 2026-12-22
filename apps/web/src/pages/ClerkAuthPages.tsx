import { AuthenticateWithRedirectCallback, SignIn, SignUp, SignedIn, SignedOut } from "@clerk/clerk-react";
import { Navigate, useLocation } from "react-router-dom";

/** Clerk's prebuilt sign-in form. Email, password, and any social providers enabled in the Clerk dashboard. */
export function ClerkSignInPage() {
  const location = useLocation();
  if (location.pathname.endsWith("/sso-callback")) return <AuthenticateWithRedirectCallback />;
  return (
    <div className="flex justify-center pt-10">
      <SignedIn>
        <Navigate to="/" replace />
      </SignedIn>
      <SignedOut>
        <SignIn routing="path" path="/sign-in" signUpUrl="/sign-up" fallbackRedirectUrl="/" />
      </SignedOut>
    </div>
  );
}

/** Clerk's prebuilt sign-up form, for new users who need an account before an admin grants workspace access. */
export function ClerkSignUpPage() {
  const location = useLocation();
  if (location.pathname.endsWith("/sso-callback")) return <AuthenticateWithRedirectCallback />;
  return (
    <div className="flex justify-center pt-10">
      <SignedIn>
        <Navigate to="/" replace />
      </SignedIn>
      <SignedOut>
        <SignUp routing="path" path="/sign-up" signInUrl="/sign-in" fallbackRedirectUrl="/" />
      </SignedOut>
    </div>
  );
}
