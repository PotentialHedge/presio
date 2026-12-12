import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/CopyField";
import { authEnabled } from "@/lib/authMode";
import { deleteHandout, handoutPlugins, handoutRecord, handoutUrl, publishHandout, type HandoutRecord } from "@/lib/handouts";
import type { Deck } from "@/lib/deck";
import type { LoadedPlugin } from "@/lib/plugins/manifest";

/**
 * The handout link on the share dialog: a copy of the deck anyone can open to
 * page through on their own, with no presenter (lib/handouts.ts). Works for a
 * local deck as well as a synced one — it's a separate upload, a snapshot of
 * the deck as it is now.
 */
export function HandoutLinkField({
  deckId,
  deck,
  plugins,
  origin,
  loggedIn,
  onLogin,
}: {
  deckId: string;
  deck: Deck;
  /** The plugins running for the presenter: those with a viewer side run in the handout. */
  plugins: LoadedPlugin[];
  /** Where the link points when there's no viewer origin (lib/handouts.ts). */
  origin: string;
  loggedIn: boolean;
  onLogin: () => void;
}) {
  const [record, setRecord] = useState<HandoutRecord | null>(() => handoutRecord(deckId));
  const [busy, setBusy] = useState<"publish" | "delete" | null>(null);
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState(false);

  const publish = async () => {
    setBusy("publish");
    setError("");
    setUpdated(false);
    try {
      const bytes = await deck.pdf.getData();
      const had = !!record;
      setRecord(await publishHandout(deckId, { bytes, filename: deck.filename }, handoutPlugins(plugins)));
      setUpdated(had);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't create the handout");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy("delete");
    setError("");
    try {
      await deleteHandout(deckId);
      setRecord(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't delete the handout");
    } finally {
      setBusy(null);
    }
  };

  const expires = record?.expiresAt ? new Date(record.expiresAt).toLocaleDateString() : "";

  return (
    <div className="space-y-1.5" data-testid="handout-link">
      {record ? (
        <>
          <CopyField label="Handout link" value={handoutUrl(record.id, origin)} />
          <p className="text-xs text-muted-foreground">
            Anyone with the link can page through these slides on their own, download the PDF or open it in their
            own Presio.{expires && ` Until ${expires}.`}
          </p>
          <div className="flex gap-2 items-center">
            <Button size="sm" variant="outline" disabled={!!busy} onClick={publish}>
              {busy === "publish" ? "Updating…" : "Update to this version"}
            </Button>
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={remove}>
              {busy === "delete" ? "Deleting…" : "Delete link"}
            </Button>
            {updated && !busy && <span className="text-xs text-muted-foreground">Updated</span>}
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">Handout link</p>
          <p className="text-xs text-muted-foreground">
            A link for anyone to page through these slides on their own — no presenter needed. It uploads a copy of
            this version of the deck, kept for 30 days.
          </p>
          {authEnabled && !loggedIn ? (
            <Button size="sm" variant="outline" onClick={onLogin}>
              Log in to create a handout link
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={!!busy} onClick={publish} data-testid="handout-create">
              {busy ? "Creating…" : "Create handout link"}
            </Button>
          )}
        </>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
