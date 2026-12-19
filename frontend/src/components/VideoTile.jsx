import { useEffect, useRef } from "react";

export default function VideoTile({
  track,
  label,
  badge,
  isLocal = false,
  mirror,
  fit = "cover",
  emptyText = "Waiting for video...",
  videoRef: externalVideoRef,
  variant = "card",
  compact = false,
  onClick,
  className = "",
}) {
  const internalVideoRef = useRef(null);
  const videoRef = externalVideoRef || internalVideoRef;

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !track) return undefined;

    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track, videoRef]);

  const shouldMirror =
    mirror !== undefined ? mirror : isLocal && fit !== "contain";

  const classes = [
    shouldMirror ? "mirror" : "",
    fit === "contain" ? "fit-contain" : "",
  ]
    .filter(Boolean)
    .join(" ");

  if (variant === "overlay") {
    return (
      <div
        onClick={onClick}
        className={`video-tile-overlay ${compact ? "is-compact" : ""} ${
          onClick ? "is-clickable" : ""
        } ${className}`}
      >
        {track ? (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted={isLocal}
            className={classes}
          />
        ) : (
          <div className="video-overlay-empty">{emptyText}</div>
        )}

        {(label || badge) && (
          <div className="video-overlay-meta">
            {label && <span className="video-overlay-chip">{label}</span>}
            {badge && !compact && (
              <span className="video-overlay-badge">{badge}</span>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`video-tile ${className}`} onClick={onClick}>
      <div className="video-header">
        <span className="video-label">{label}</span>
        {badge && <span className="video-badge">{badge}</span>}
      </div>
      <div className="video-stage">
        {track ? (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted={isLocal}
            className={classes}
          />
        ) : (
          <div className="video-empty">{emptyText}</div>
        )}
      </div>
    </div>
  );
}
