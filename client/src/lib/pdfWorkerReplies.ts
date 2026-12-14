// Runs inside the pdf.js worker (see pdfWorker.ts), before pdf.js itself.
//
// An attachment pdf.js reads from an uncompressed stream — an mp4, a GIF:
// anything already compressed is stored as is — comes back as a view onto
// the whole file's bytes. Posting that view to the page copies its entire
// buffer, not the part it shows, so every such attachment arrived as its own
// copy of the PDF: a 41 MB deck with 195 attachments read as 34 MB of
// attachments held by 2.3 GB of buffers, in every frame that read them.
// Replies get just the bytes they show.

const scope = self as unknown as { postMessage: (message: unknown, transfer?: Transferable[]) => void };
const post = scope.postMessage.bind(scope);

/** A view worth copying out: it shows a small part of a big buffer. */
const oversized = (v: unknown): v is Uint8Array =>
  v instanceof Uint8Array && v.buffer.byteLength > v.byteLength * 2 + 65536;

scope.postMessage = (message: unknown, transfer?: Transferable[]) => {
  if (message && typeof message === "object" && "data" in message) {
    const data = (message as { data: unknown }).data;
    if (oversized(data)) message = { ...message, data: data.slice() };
  }
  if (transfer) post(message, transfer);
  else post(message);
};

export {};
