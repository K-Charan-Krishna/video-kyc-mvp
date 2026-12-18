import { useEffect, useRef, useState } from "react";

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export default function ChatPanel({ messages = [], onSend, disabled = false }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const bottomRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!text.trim() || disabled || sending) return;
    setSending(true);
    try {
      const sent = await onSend?.(text);
      if (sent) setText("");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="chat-panel">
      <div className="chat-header">
        <strong>Live Chat</strong>
        <span className="muted">{messages.length} message(s)</span>
      </div>
      <div className="chat-messages">
        {messages.length === 0 ? (
          <div className="muted center chat-empty">
            No messages yet. Say hello to start chatting.
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`chat-bubble ${m.isSelf ? "chat-self" : "chat-peer"}`}
            >
              <div className="chat-meta">
                <span>
                  {m.isSelf ? "You" : m.senderName} ({m.senderRole})
                </span>
                <span>{formatTime(m.timestamp)}</span>
              </div>
              <div className="chat-text">{m.text}</div>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>
      <form onSubmit={handleSubmit} className="chat-form">
        <input
          type="text"
          placeholder="Type a message..."
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={disabled || sending}
        />
        <button
          type="submit"
          disabled={disabled || sending || !text.trim()}
          className="btn btn-primary"
        >
          Send
        </button>
      </form>
    </div>
  );
}
