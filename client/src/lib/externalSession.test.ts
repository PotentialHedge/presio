// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock our own pdf module so loadExternalPdfMeta doesn't actually fetch/parse
// a PDF. loadPdf/destroyPdf are the seam the app loads documents through (they
// own the pdf.js loading task), so stubbing them here also keeps the pdf.js
// worker side-effect out of the test environment.
//
// We capture the URL loadPdf was asked for to assert URL normalization.
const loadPdf = vi.fn();
const destroyPdf = vi.fn();
vi.mock("@/lib/pdf", () => ({
  loadPdf: (arg: unknown) => loadPdf(arg),
  destroyPdf: (arg: unknown) => destroyPdf(arg),
}));

import { loadExternalPdfMeta } from "./externalSession";
import { takeOpenedPdf } from "./deckHandoff";

function mockPdf(numPages: number) {
  loadPdf.mockResolvedValue({ numPages });
}

describe("loadExternalPdfMeta", () => {
  beforeEach(() => {
    loadPdf.mockReset();
    destroyPdf.mockReset();
  });

  it("rewrites a github.com blob URL to raw.githubusercontent.com", async () => {
    mockPdf(5);
    const meta = await loadExternalPdfMeta(
      "https://github.com/me/repo/blob/main/slides/deck.pdf"
    );
    expect(loadPdf).toHaveBeenCalledWith(
      "https://raw.githubusercontent.com/me/repo/main/slides/deck.pdf"
    );
    expect(meta.url).toBe(
      "https://raw.githubusercontent.com/me/repo/main/slides/deck.pdf"
    );
    expect(meta.totalSlides).toBe(5);
    expect(meta.filename).toBe("deck");
    // The opened document is stashed for Presentation to adopt without re-fetching.
    expect(takeOpenedPdf(meta.url)?.totalSlides).toBe(5);
  });

  it("rewrites a github.com raw URL too", async () => {
    mockPdf(1);
    const meta = await loadExternalPdfMeta(
      "https://github.com/me/repo/raw/main/a.pdf"
    );
    expect(meta.url).toBe("https://raw.githubusercontent.com/me/repo/main/a.pdf");
  });

  it("passes non-github HTTPS URLs through unchanged", async () => {
    mockPdf(3);
    const meta = await loadExternalPdfMeta("https://example.com/files/talk.pdf");
    expect(loadPdf).toHaveBeenCalledWith("https://example.com/files/talk.pdf");
    expect(meta.url).toBe("https://example.com/files/talk.pdf");
    expect(meta.filename).toBe("talk");
  });

  it("falls back to 'Presentation' when no usable filename", async () => {
    mockPdf(2);
    const meta = await loadExternalPdfMeta("https://example.com/");
    expect(meta.filename).toBe("Presentation");
  });

  it("rejects non-https URLs", async () => {
    await expect(loadExternalPdfMeta("http://example.com/x.pdf")).rejects.toThrow(
      /https/
    );
    expect(loadPdf).not.toHaveBeenCalled();
  });

  it("rejects malformed URLs", async () => {
    await expect(loadExternalPdfMeta("not a url")).rejects.toThrow(/valid URL/);
  });

  it("throws a friendly error when the PDF fails to load", async () => {
    loadPdf.mockRejectedValue(new Error("CORS"));
    await expect(
      loadExternalPdfMeta("https://example.com/x.pdf")
    ).rejects.toThrow(/Couldn't load a PDF/);
  });
});
