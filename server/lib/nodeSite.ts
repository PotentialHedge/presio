import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import { localBlobsDir } from "../local/paths.js";
import { FILE_CACHE, isPublicFile, staticFileHeaders, type Site } from "./site.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const docsDir = path.join(root, "server/agent/content");
const clientDist = path.join(root, "client/dist");

// Newest content file, set at image build time (git checkout).
const updated = new Date(
  Math.max(...fs.readdirSync(docsDir).map((f) => fs.statSync(path.join(docsDir, f)).mtime.getTime()))
)
  .toISOString()
  .slice(0, 10);

let indexHtml: string | undefined;

/** The app's files, read from the checkout or image it runs from. */
export const nodeSite: Site = {
  doc: (name) => fs.readFileSync(path.join(docsDir, name), "utf8"),
  docsUpdated: () => updated,
  indexHtml: () => (indexHtml ??= fs.readFileSync(path.join(clientDist, "index.html"), "utf8")),
  mount(app) {
    // JSON schemas for the sidecar format — served at /schema/*.json
    app.use("/schema", express.static(path.join(root, "schema"), { index: false }));

    // Local mode's blob store (server/local/blobStore.ts) writes PDFs here and
    // hands back relative /files/... URLs. In Supabase mode this directory
    // never exists.
    const stored = express.static(path.join(localBlobsDir(), "presentations"), {
      index: false,
      cacheControl: false,
      setHeaders: (res) => res.setHeader("Cache-Control", FILE_CACHE),
    });
    app.use("/files/presentations", (req, res, next) => (isPublicFile(req.path.slice(1)) ? stored(req, res, next) : next()));
    app.use("/files", (_req, res) => {
      res.status(404).json({ error: "Not found" });
    });

    // index: false so "/" falls through to the app's catch-all and gets its
    // canonical/og:url tags like every other route.
    app.use(
      express.static(clientDist, {
        index: false,
        setHeaders: (res, filePath) => {
          const urlPath = "/" + path.relative(clientDist, filePath).split(path.sep).join("/");
          for (const [name, value] of Object.entries(staticFileHeaders(urlPath))) res.setHeader(name, value);
        },
      })
    );
  },
};
