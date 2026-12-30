// What a bundled server (worker/) needs before anything else is imported. Node
// doesn't.

// @ts-expect-error: pdf.js ships no types for it
import * as pdfWorker from "pdfjs-dist/legacy/build/pdf.worker.mjs";

// pdf.js would load its worker with a dynamic import, by a path that doesn't
// exist in the bundle. It uses this global instead when it is there.
(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = pdfWorker;
