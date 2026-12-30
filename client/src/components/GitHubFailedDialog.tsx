import { Button } from "@/components/ui/button";
import { DialogOverlay } from "@/components/ui/dialog-overlay";
import { useAuth } from "@/hooks/useAuth";

/** Shown on returning from a GitHub sign-in that didn't work, on whichever page
 *  it was started from. */
export function GitHubFailedDialog() {
  const { gitHubFailed, clearGitHubFailed } = useAuth();
  if (!gitHubFailed) return null;
  return (
    <DialogOverlay onClose={clearGitHubFailed} maxWidth="max-w-xs">
      <div className="space-y-3 text-center">
        <h2 className="text-lg font-semibold">GitHub sign-in didn't work</h2>
        <p className="text-sm text-muted-foreground">
          It was cancelled, or the email address on your GitHub account isn't confirmed there. Try again, or log in with
          your email and password.
        </p>
        <Button className="w-full" variant="outline" onClick={clearGitHubFailed}>
          Close
        </Button>
      </div>
    </DialogOverlay>
  );
}
