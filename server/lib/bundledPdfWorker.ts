// For a bundled server (worker/): pdf.js would load its worker with a dynamic
// import, by a path that doesn't exist in the bundle. It uses this global
// instead when it is there. Imported for its effect; Node doesn't need it.
// @ts-expect-error: pdf.js ships no types for it
import * as pdfWorker from "pdfjs-dist/legacy/build/pdf.worker.mjs";

(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = pdfWorker;
