import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogOverlay } from "@/components/ui/dialog-overlay";
import { useAuth } from "@/hooks/useAuth";
import { useBotCheck } from "@/hooks/useBotCheck";
import { AuthError } from "@/lib/authApi";
import { githubEnabled, signUpEnabled } from "@/lib/authMode";
import { GitHubIcon } from "@/components/GitHubIcon";

const INPUT =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const LINK =
  "text-xs text-muted-foreground hover:text-foreground transition-colors underline underline-offset-4 mx-auto block";

/** Seconds before another code may be asked for. */
const RESEND_AFTER = 60;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

export function LoginDialog({ onClose }: { onClose: () => void }) {
  const { signInWithGitHub, signInWithPassword, signUp, requestCode, setPassword: confirmPassword } = useAuth();
  const { ref: botCheckRef, check: checkBot } = useBotCheck();
  // "forgot": asking for the address to mail a code to. "code": entering it.
  const [mode, setMode] = useState<"signin" | "signup" | "forgot" | "code">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  // In "code": the password to set is the one just typed (a new account),
  // rather than one still to choose (a forgotten one).
  const [passwordChosen, setPasswordChosen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [resendIn, setResendIn] = useState(0);
  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  const go = (next: typeof mode) => {
    setMode(next);
    setError("");
    setCode("");
  };

  const awaitCode = (chosen: boolean) => {
    go("code");
    setPasswordChosen(chosen);
    setResendIn(RESEND_AFTER);
  };

  const run = async (action: () => Promise<void>) => {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (e: unknown) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = () =>
    run(async () => {
      if (mode === "signup") {
        await signUp(email, password, await checkBot());
        awaitCode(true);
      } else if (mode === "forgot") {
        await requestCode(email, await checkBot());
        setPassword("");
        awaitCode(false);
      } else if (mode === "code") {
        await confirmPassword(email, code.trim(), password);
        // The code is used up now, so whatever goes wrong from here is for the
        // login form.
        go("signin");
        await signInWithPassword(email, password, await checkBot());
        onClose();
      } else {
        try {
          await signInWithPassword(email, password, await checkBot());
          onClose();
        } catch (e) {
          if (!(e instanceof AuthError) || e.code !== "EMAIL_NOT_VERIFIED" || !signUpEnabled) throw e;
          // Signed up earlier and never entered the code: carry on from there.
          await requestCode(email, await checkBot());
          awaitCode(true);
        }
      }
    });

  const resend = () =>
    run(async () => {
      await requestCode(email, await checkBot());
      setCode("");
      setResendIn(RESEND_AFTER);
    });

  const ready = {
    signin: !!email && !!password,
    signup: !!email && !!password,
    forgot: !!email,
    code: !!code.trim() && !!password,
  }[mode];

  return (
    <DialogOverlay onClose={onClose} maxWidth="max-w-xs">
      <div className="space-y-1 text-center">
        <h2 className="text-lg font-semibold">
          {{ signin: "Log in", signup: "Create account", forgot: "Reset password", code: "Check your email" }[mode]}
        </h2>
        <p className="text-xs text-muted-foreground">
          {mode === "code" ? (
            <>
              {passwordChosen ? "We sent a code to " : "If there's an account for it, we sent a code to "}
              <span className="font-medium text-foreground break-all">{email}</span>. Nothing after a minute? Look in
              your spam folder.
            </>
          ) : mode === "forgot" ? (
            "Enter your email and we'll send you a code to set a new password with."
          ) : (
            "Log in to share presentations online across devices."
          )}
        </p>
      </div>

      {githubEnabled && (mode === "signin" || mode === "signup") && (
        <>
          <Button variant="outline" className="w-full" disabled={busy} onClick={() => run(signInWithGitHub)}>
            <GitHubIcon />
            Continue with GitHub
          </Button>

          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <span className="w-full border-t" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-card px-2 text-muted-foreground">or</span>
            </div>
          </div>
        </>
      )}

      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void submit();
        }}
      >
        {/* Kept for password managers while the code is entered, which save the
            password under it. */}
        <input
          type="email"
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value.trim())}
          className={mode === "code" ? "hidden" : INPUT}
          readOnly={mode === "code"}
          autoComplete="username"
        />
        {mode === "code" && (
          <input
            type="text"
            inputMode="numeric"
            placeholder="Code from the email"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className={`${INPUT} text-center font-mono tracking-widest`}
            autoComplete="one-time-code"
            autoFocus
          />
        )}
        {mode !== "forgot" && !(mode === "code" && passwordChosen) && (
          <input
            type="password"
            placeholder={mode === "signin" ? "Password" : mode === "signup" ? "Password (8 characters or more)" : "New password (8 characters or more)"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={INPUT}
            autoComplete={mode === "signin" ? "current-password" : "new-password"}
          />
        )}
        <div ref={botCheckRef} className="flex justify-center empty:hidden" />
        {error && <p className="text-sm text-destructive">{error}</p>}
        <Button type="submit" className="w-full" disabled={!ready || busy}>
          {busy
            ? "Please wait…"
            : { signin: "Log in", signup: "Sign up", forgot: "Send code", code: passwordChosen ? "Confirm" : "Set password" }[mode]}
        </Button>
        {mode === "code" && (
          <Button type="button" variant="outline" className="w-full" disabled={resendIn > 0 || busy} onClick={resend}>
            {resendIn > 0 ? `Send another code (${resendIn}s)` : "Send another code"}
          </Button>
        )}
      </form>

      {signUpEnabled && mode === "signin" && (
        <button type="button" onClick={() => go("forgot")} className={LINK}>
          Forgot password?
        </button>
      )}
      {signUpEnabled && (
        <button
          type="button"
          onClick={() => {
            if (mode === "code") setEmail("");
            go(mode === "signin" ? "signup" : mode === "code" && passwordChosen ? "signup" : "signin");
          }}
          className={LINK}
        >
          {mode === "signin"
            ? "Need an account? Sign up"
            : mode === "code"
              ? "Use a different email"
              : "Already have an account? Log in"}
        </button>
      )}
    </DialogOverlay>
  );
}
