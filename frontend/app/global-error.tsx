"use client";

/* Rendered when the root layout itself fails, so it cannot rely on globals.css or fonts. */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          background: "#FAF8F5",
          color: "#1F2328",
          fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif",
          padding: 16,
        }}
      >
        <main style={{ maxWidth: 420, textAlign: "center" }} role="alert">
          <h1 style={{ fontFamily: "Georgia, serif", fontSize: 30, margin: "0 0 12px" }}>
            Docent hit a snag
          </h1>
          <p style={{ color: "#5C6370", lineHeight: 1.6, margin: 0 }}>
            Something went wrong while loading the app. Please try again.
          </p>
          {error.digest && (
            <p style={{ color: "#5C6370", fontFamily: "monospace", fontSize: 12 }}>
              Reference: {error.digest}
            </p>
          )}
          <button
            onClick={reset}
            style={{
              marginTop: 24,
              minHeight: 44,
              padding: "0 24px",
              borderRadius: 9999,
              border: "none",
              background: "#0F5E5A",
              color: "#FFFFFF",
              fontSize: 15,
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
