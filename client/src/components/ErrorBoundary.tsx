import { Component, type ReactNode } from "react";
import { captureException } from "@/lib/analytics";

/** The last resort for an error while rendering, which would otherwise leave a
 *  blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    // A render error caught here never reaches window.onerror, so Umami's
    // automatic capture would miss the one crash that blanks the whole app.
    captureException(error, { where: "error-boundary" });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, textAlign: "center" }}>
        <p>Something went wrong. Please reload the page.</p>
      </div>
    );
  }
}
