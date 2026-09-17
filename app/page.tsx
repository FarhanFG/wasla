export default function Home() {
  return (
    <main style={{ maxWidth: 920, margin: "40px auto", padding: 16 }}>
      <h1 style={{ fontSize: 28, marginBottom: 8 }}>
        Waslaa — Core Speech Engine
      </h1>
      <p style={{ color: "#444", lineHeight: 1.5 }}>
        This service exposes a real-time transcription API via REST + WebSocket.
      </p>
      <ul style={{ marginTop: 16, lineHeight: 1.7 }}>
        <li>
          <code>POST /api/sessions</code> — create a session
        </li>
        <li>
          <code>WS /api/stream?sessionId=...</code> — stream 16kHz mono PCM
        </li>
        <li>
          <code>DELETE /api/sessions/:id</code> — finalize a session
        </li>
      </ul>
      <div style={{ marginTop: 20 }}>
        <a
          href="/test"
          style={{
            display: "inline-block",
            padding: "10px 14px",
            borderRadius: 10,
            border: "1px solid #ddd",
            textDecoration: "none",
            color: "#111",
            background: "#fafafa"
          }}
        >
          Open Test Console →
        </a>
      </div>
    </main>
  );
}

