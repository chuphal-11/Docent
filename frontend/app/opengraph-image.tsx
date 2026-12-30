import { ImageResponse } from "next/og";

export const alt = "Docent: your documents, guided";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: "72px 80px",
        background: "#FAF8F5",
        color: "#1F2328",
        fontFamily: "Georgia, serif",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
        <svg width="72" height="72" viewBox="0 0 64 64" fill="none">
          <rect width="64" height="64" rx="14" fill="#0F5E5A" />
          <path d="M18 48V30a14 14 0 0 1 28 0v18" stroke="#FAF8F5" strokeWidth="4.5" strokeLinecap="round" />
          <path d="M14 48h36" stroke="#FAF8F5" strokeWidth="4.5" strokeLinecap="round" />
          <circle cx="32" cy="31" r="4.5" fill="#D4B47A" />
        </svg>
        <div style={{ fontSize: 44, fontWeight: 700 }}>Docent</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ fontSize: 92, fontWeight: 700, lineHeight: 1.05, letterSpacing: -2 }}>
          Your documents,
        </div>
        <div
          style={{ fontSize: 92, fontWeight: 700, lineHeight: 1.05, color: "#0F5E5A", fontStyle: "italic" }}
        >
          guided.
        </div>
        <div
          style={{ marginTop: 32, fontSize: 32, color: "#5C6370", fontFamily: "sans-serif", maxWidth: 900 }}
        >
          Ask questions in plain language. Get answers with citations you can verify.
        </div>
      </div>
      <div style={{ display: "flex", gap: 14 }}>
        {["Hybrid retrieval", "Every claim cited", "Streaming answers"].map((t) => (
          <div
            key={t}
            style={{
              display: "flex",
              fontSize: 22,
              fontFamily: "sans-serif",
              padding: "10px 20px",
              borderRadius: 999,
              background: "#F2E3C2",
              color: "#5E4718",
            }}
          >
            {t}
          </div>
        ))}
      </div>
    </div>,
    size,
  );
}
