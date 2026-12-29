import { useEffect, useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { isOutdated, onOutdatedChange, watchProtocol } from "@/lib/protocol";

/**
 * Asks for a reload when Presio was updated in a way this page can't follow
 * (lib/protocol.ts). Never on an audience's window: those reload by themselves,
 * and a prompt there could end up on the projector.
 */
export function ReloadPrompt() {
  const { pathname, search } = useLocation();
  const outdated = useSyncExternalStore(onOutdatedChange, isOutdated);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => watchProtocol(), []);

  const role = new URLSearchParams(search).get("role") ?? "viewer";
  const audience = /^\/h\/[^/]+\/?$/.test(pathname) || (/^\/s\/[^/]+\/?$/.test(pathname) && role === "viewer");
  if (!outdated || dismissed || audience) return null;

  return (
    <div
      role="status"
      data-testid="reload-prompt"
      className="fixed inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-50 mx-auto flex max-w-md flex-wrap items-center justify-end gap-2 rounded-lg border bg-background p-3 text-sm shadow-lg"
    >
      <p className="min-w-0 flex-1 basis-48">Presio was updated. Reload this page to keep it working.</p>
      <Button size="sm" variant="outline" onClick={() => setDismissed(true)}>
        Later
      </Button>
      <Button size="sm" onClick={() => window.location.reload()}>
        Reload
      </Button>
    </div>
  );
}
