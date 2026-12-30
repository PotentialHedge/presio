import { Button } from "@/components/ui/button";
import { DialogOverlay } from "@/components/ui/dialog-overlay";
import { SessionQRCode } from "@/components/SessionQRCode";
import { CopyField } from "@/components/CopyField";
import { ControllerLinkField } from "@/components/ControllerLinkField";
import { LanAddressField } from "@/components/LanAddressField";
import type { LanStatus } from "@/lib/joinUrl";
import { ShareEmptyState } from "@/components/ShareEmptyState";
import { authEnabled } from "@/lib/authMode";
import { sharingAvailable } from "@/lib/siteMode";

// Share overlay shared by desktop and mobile. For a local (not-yet-synced)
// session it prompts the presenter to sync online; otherwise it shows the QR
// code and the viewer/controller links. Either way, below: the handout link,
// for people to page through the deck on their own.
export function ShareDialog({
  id,
  viewerUrl,
  controllerUrl,
  controllerLinkReady,
  controllerLinkBusy,
  controllerLinkError,
  onCreateControllerLink,
  lanAddress,
  onLanAddressChange,
  lanStatus,
  lanOrigin,
  lanShareable,
  local,
  loggedIn,
  syncing,
  syncError,
  capReached,
  onLogin,
  onSync,
  onClose,
  handout,
  maxWidth = "max-w-[50%]",
}: {
  id: string;
  viewerUrl: string;
  controllerUrl: string;
  /** Whether controllerUrl carries the passphrase (components/ControllerLinkField). */
  controllerLinkReady: boolean;
  controllerLinkBusy: boolean;
  controllerLinkError: string;
  onCreateControllerLink: () => void;
  lanAddress: string;
  onLanAddressChange: (address: string) => void;
  lanStatus: LanStatus;
  lanOrigin: string;
  lanShareable: boolean;
  local: boolean;
  loggedIn: boolean;
  syncing: boolean;
  syncError: string;
  capReached: boolean;
  onLogin: () => void;
  onSync: () => void;
  onClose: () => void;
  /** The handout link (components/HandoutLinkField): for local decks too. */
  handout?: React.ReactNode;
  maxWidth?: string;
}) {
  return (
    <DialogOverlay onClose={onClose} maxWidth={maxWidth}>
      {local ? (
        <>
          <p className="text-sm text-muted-foreground text-center">
            {!sharingAvailable
              ? "This presentation is local to this browser. Open the viewer in another window or on another screen of this computer."
              : authEnabled
              ? "This presentation is local to this browser. Sync it online to let viewers join from any device."
              : "This presentation is local to this browser. Share it on your network to let other devices here join — open Presio at this machine's LAN IP (not localhost) so the code and QR are reachable."}
          </p>
          <br />
          <br />
          <ShareEmptyState
            id={id}
            loggedIn={loggedIn}
            syncing={syncing}
            syncError={syncError}
            capReached={capReached}
            onLogin={onLogin}
            onSync={onSync}
          />
        </>
      ) : (
        <>
          <SessionQRCode sessionId={id} url={viewerUrl} shareable={lanShareable} />
          {lanShareable && (
            <div className="space-y-2">
              <CopyField label="Viewer link" value={viewerUrl} />
              <ControllerLinkField
                url={controllerUrl}
                ready={controllerLinkReady}
                busy={controllerLinkBusy}
                error={controllerLinkError}
                onCreate={onCreateControllerLink}
              />
            </div>
          )}
          <LanAddressField
            value={lanAddress}
            onChange={onLanAddressChange}
            status={lanStatus}
            origin={lanOrigin}
            shareable={lanShareable}
          />
        </>
      )}
      {handout && <div className="border-t pt-4 mt-2">{handout}</div>}
      <br />
      <Button className="w-full" variant="ghost" onClick={onClose}>
        Close
      </Button>
    </DialogOverlay>
  );
}
