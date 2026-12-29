import { useEffect, useState } from "react";
import { useSearchParams, useNavigate, Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { GitHubIcon } from "@/components/GitHubIcon";
import { SyncedSlots } from "@/components/SyncedSlots";
import { useAuth } from "@/hooks/useAuth";
import { GitHubLinkError, openPdfLink } from "@/lib/externalSession";
import { forgetDeckRetained } from "@/lib/plugins/host";
import { supabase } from "@/lib/supabaseClient";
import { track } from "@/lib/analytics";

interface Failure {
  message: string;
  code?: string;
}

// Deep link: /present?from=<url-to-pdf> creates a shareable session from an
// externally-hosted PDF and drops the visitor straight into the controller.
// Lets a presentation be launched from a single URL with no upload, and no
// login unless the PDF is a GitHub release or in a private GitHub repository.
export default function Present() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { signInWithGitHub } = useAuth();
  const from = searchParams.get("from") || "";
  const [failure, setFailure] = useState<Failure | null>(null);
  // Bumped to try again, once ending another presentation has made room.
  const [attempt, setAttempt] = useState(0);
  // Missing-param is derivable from the URL — no effect/state needed for it.
  const error = from ? failure : { message: "Missing ?from=<url> parameter." };

  useEffect(() => {
    let cancelled = false;
    if (!from) return;
    (async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const { id, continued, reset } = await openPdfLink(from, sessionData.session?.access_token);
        track("present-link", { ok: true });
        if (reset) forgetDeckRetained(id);
        if (!cancelled) {
          navigate(`/s/${id}?role=controller`, {
            replace: true,
            ...(continued ? { state: { deckReplaced: Date.now() } } : {}),
          });
        }
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : "Failed to start presentation";
        track("present-link", { ok: false, error: message });
        if (!cancelled) setFailure({ message, code: e instanceof GitHubLinkError ? e.code : undefined });
      }
    })();
    return () => { cancelled = true; };
  }, [from, navigate, attempt]);

  if (error) {
    const needsGitHub = error.code === "sign_in" || error.code === "github_sign_in";
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-4">
        <Card className="w-full max-w-sm">
          <CardContent className="pt-6 space-y-4 text-center">
            {!needsGitHub && <p className="text-3xl">😕</p>}
            <h2 className="text-lg font-semibold">{error.message}</h2>
            {error.code === "cap_reached" && (
              <SyncedSlots
                onFreed={() => {
                  setFailure(null);
                  setAttempt((n) => n + 1);
                }}
              />
            )}
            {needsGitHub && (
              // Comes back to this page, which then opens the link.
              <Button
                className="w-full gap-2"
                onClick={() =>
                  signInWithGitHub().catch((e: unknown) =>
                    setFailure({ message: e instanceof Error ? e.message : "Sign-in failed", code: error.code })
                  )
                }
              >
                <GitHubIcon />
                Sign in with GitHub
              </Button>
            )}
            <Button asChild className="w-full" variant={needsGitHub ? "outline" : "default"}>
              <Link to="/">Back to Home</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center">
      <p className="text-muted-foreground">Starting presentation…</p>
    </div>
  );
}
