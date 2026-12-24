"use client";

/**
 * Milestone 49 (redesign Stage 5) -- last-resort boundary for a failure in the root layout itself. It replaces the
 * whole document, so it brings its own <html>/<body> and inline styles (the app's CSS may be what failed).
 * Shows only the error reference, never the message.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: "system-ui, sans-serif", background: "#F7F8F6", color: "#17251E" }}>
        <main style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
          <div role="alert" style={{ maxWidth: 440, background: "#fff", border: "1px solid #F3C7C7", borderRadius: 12, padding: 24 }}>
            <h1 style={{ fontSize: 18, margin: 0 }}>Willsgrove SalesFlow could not start</h1>
            <p style={{ fontSize: 14, color: "#5E6B63" }}>
              Try again in a moment. If it keeps happening, tell your administrator{error.digest ? ` and give them this reference: ${error.digest}` : ""}.
            </p>
            <button type="button" onClick={() => reset()} style={{ background: "#173D2E", color: "#fff", border: 0, borderRadius: 8, padding: "8px 16px", fontWeight: 600, cursor: "pointer" }}>
              Try again
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
