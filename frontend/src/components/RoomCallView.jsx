import { useRef, useState } from "react";
import ChatPanel from "./ChatPanel";
import VideoTile from "./VideoTile";

const SNAPSHOT_WATERMARKS = [
  { value: "CANDIDATE_PHOTO", label: "Candidate Photo" },
  { value: "HOUSE_PHOTO", label: "House / Building" },
  { value: "IDENTITY_PROOF", label: "Identity Proof" },
  { value: "ADDRESS_PROOF", label: "Address Proof" },
  { value: "SCREEN_SHARE_EVIDENCE", label: "Screen Share Evidence" },
  { value: "SURROUNDINGS", label: "Surroundings / Landmark" },
];

function formatDuration(totalSec) {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export default function RoomCallView({
  room,
  selfLabel,
  peer,
  peerFallbackLabel,
  waitingText,
  connectedPrefix,
  onComplete,
  agentTools,
}) {
  const peerVideoRef = useRef(null);
  const peerScreenRef = useRef(null);
  const imageInputRef = useRef(null);
  const [snapshotCategory, setSnapshotCategory] = useState("HOUSE_PHOTO");
  const [showMobileShareOptions, setShowMobileShareOptions] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const hasScreenShare = Boolean(peer?.screenTrack || room.localScreenTrack);

  const handleScreenShareClick = async () => {
    const res = await room.toggleScreenShare();
    if (res?.needsMobileFallback) {
      setShowMobileShareOptions(true);
    } else if (res?.started || res?.stopped) {
      setShowMobileShareOptions(false);
    }
  };

  const handleImageFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const ok = await room.startImageScreenShare(file);
    if (ok) {
      setShowMobileShareOptions(false);
    }
  };

  const handleCopyCurrentLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      // ignore clipboard errors
    }
  };

  const captureFromVideoElement = async (videoEl, sourceTag) => {
    if (!videoEl || !videoEl.videoWidth || !videoEl.videoHeight) {
      agentTools?.onSnapshotError?.("Candidate video is not active yet.");
      return;
    }

    const selectedOption =
      SNAPSHOT_WATERMARKS.find((o) => o.value === snapshotCategory) ||
      SNAPSHOT_WATERMARKS[0];

    const canvas = document.createElement("canvas");
    canvas.width = videoEl.videoWidth;
    canvas.height = videoEl.videoHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);

    // Stamp watermark bar along the bottom of the snapshot image
    const gps = agentTools?.candidateGps;
    const gpsSuffix =
      gps && typeof gps.latitude === "number" && typeof gps.longitude === "number"
        ? ` | GPS: ${gps.latitude.toFixed(5)}, ${gps.longitude.toFixed(5)}`
        : "";
    const timestamp = new Date().toLocaleString();
    const watermarkText = `${selectedOption.label.toUpperCase()} | ${room.roomId} | ${timestamp}${gpsSuffix}`;

    const barHeight = Math.max(36, Math.round(canvas.height * 0.075));
    const fontSize = Math.max(13, Math.round(barHeight * 0.42));
    ctx.fillStyle = "rgba(0, 0, 0, 0.68)";
    ctx.fillRect(0, canvas.height - barHeight, canvas.width, barHeight);
    ctx.fillStyle = "#ffffff";
    ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.fillText(
      watermarkText,
      14,
      canvas.height - barHeight / 2,
      canvas.width - 28
    );

    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.92)
    );
    if (!blob) {
      agentTools?.onSnapshotError?.("Could not capture snapshot frame.");
      return;
    }

    await agentTools?.onCaptureSnapshot?.({
      blob,
      fileName: `snapshot_${selectedOption.value}_${sourceTag}_${Date.now()}.jpg`,
      category: selectedOption.value,
      watermarkText,
    });
  };

  return (
    <div className="call-layout">
      <div className="call-main">
        <div className="room-bar">
          <div>
            <strong>Room: {room.roomId}</strong>
          </div>
          <span className={peer ? "pill pill-green" : "pill pill-yellow"}>
            {peer ? `${connectedPrefix} (${peer.name})` : waitingText}
          </span>
        </div>

        {hasScreenShare && (
          <div className="screen-share-wrap">
            {peer?.screenTrack && (
              <VideoTile
                track={peer.screenTrack}
                label={`${peer.name} — Shared Screen`}
                badge="Screen Share"
                fit="contain"
                videoRef={peerScreenRef}
              />
            )}
            {room.localScreenTrack && (
              <VideoTile
                track={room.localScreenTrack}
                label="Your Shared Screen"
                badge="Sharing"
                fit="contain"
                isLocal
              />
            )}
          </div>
        )}

        <div className="video-grid">
          <VideoTile
            track={peer?.videoTrack}
            label={peer ? `${peer.name}` : peerFallbackLabel}
            badge={peer ? "Connected" : "Waiting"}
            emptyText={`Waiting for ${peerFallbackLabel} video...`}
            videoRef={peerVideoRef}
          />
          <VideoTile
            track={room.localVideoTrack}
            label={selfLabel}
            badge={
              room.cameraFacingMode === "environment" ? "Back Cam" : "Front Cam"
            }
            isLocal
            mirror={room.cameraFacingMode !== "environment"}
            emptyText="Camera off"
          />
        </div>

        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          onChange={handleImageFileChange}
          style={{ display: "none" }}
        />

        <div className="controls">
          <button onClick={room.toggleMic} className="btn">
            {room.micEnabled ? "Mute Mic" : "Unmute Mic"}
          </button>
          <button onClick={room.toggleCamera} className="btn">
            {room.cameraEnabled ? "Turn Camera Off" : "Turn Camera On"}
          </button>
          <button
            onClick={() => room.switchCamera()}
            disabled={room.switchingCamera}
            className="btn"
            title="Switch between Front and Back camera"
          >
            {room.switchingCamera
              ? "Switching Camera..."
              : room.cameraFacingMode === "environment"
              ? "Switch to Front Cam"
              : "Switch to Back Cam"}
          </button>
          <button
            onClick={handleScreenShareClick}
            className={`btn ${room.screenShareEnabled ? "btn-active" : ""}`}
            title={
              room.canScreenShare
                ? "Share your screen"
                : "Share a screenshot, document image, or back camera view"
            }
          >
            {room.screenShareEnabled
              ? "Stop Screen Share"
              : room.canScreenShare
              ? "Share Screen"
              : "Share Screen / Doc"}
          </button>

          {!room.screenShareEnabled && room.canScreenShare && (
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              className="btn"
              title="Share a screenshot or document image directly"
            >
              Share Image / Doc
            </button>
          )}

          {room.screenShareKind === "image" && (
            <>
              <button
                type="button"
                onClick={room.rotateSharedImage}
                className="btn"
              >
                Rotate Doc ({room.sharedImageRotation}°)
              </button>
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                className="btn"
              >
                Change Image
              </button>
            </>
          )}

          {agentTools && (
            <button
              onClick={
                agentTools.recorder.isRecording
                  ? () => agentTools.recorder.stopRecording(true)
                  : agentTools.recorder.startRecording
              }
              disabled={
                agentTools.recorder.finalizing ||
                (!agentTools.recorder.isRecording &&
                  !peer?.screenTrack &&
                  !peer?.videoTrack)
              }
              className={`btn ${
                agentTools.recorder.isRecording ? "btn-rec" : "btn-primary"
              }`}
            >
              {agentTools.recorder.finalizing
                ? "Saving MP4..."
                : agentTools.recorder.isRecording
                ? `Stop Recording (${formatDuration(
                    agentTools.recorder.recordingSeconds
                  )})`
                : "Record Candidate (MP4)"}
            </button>
          )}

          <button onClick={room.leaveRoom} className="btn">
            Leave Room
          </button>
          {onComplete && (
            <button onClick={onComplete} className="btn btn-danger">
              Complete Meeting
            </button>
          )}
        </div>

        {showMobileShareOptions && !room.screenShareEnabled && (
          <div className="mobile-share-card">
            <div className="mobile-share-head">
              <strong>Share Document or Screen on Mobile</strong>
              <button
                type="button"
                onClick={() => setShowMobileShareOptions(false)}
                className="btn btn-sm"
              >
                Close
              </button>
            </div>
            <p className="muted" style={{ margin: "6px 0 12px", fontSize: 13 }}>
              This mobile browser restricts live OS screen capture (iOS Safari /
              in-app browsers block <code>getDisplayMedia</code>). You can share
              any screenshot or document photo directly into the call, or flip
              to your back camera:
            </p>
            <div className="mobile-share-actions">
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                className="btn btn-primary"
              >
                Share Screenshot / Document Image
              </button>
              <button
                type="button"
                onClick={async () => {
                  await room.switchCamera("environment");
                  setShowMobileShareOptions(false);
                }}
                disabled={room.switchingCamera}
                className="btn"
              >
                Use Back Camera
              </button>
              <button
                type="button"
                onClick={handleCopyCurrentLink}
                className="btn"
              >
                {copiedLink ? "Link Copied!" : "Copy Link for Chrome"}
              </button>
            </div>
          </div>
        )}

        {agentTools && (
          <div className="watermark-bar">
            <label className="watermark-label">
              <span>Snapshot Watermark:</span>
              <select
                value={snapshotCategory}
                onChange={(e) => setSnapshotCategory(e.target.value)}
                disabled={agentTools.capturingSnapshot}
              >
                {SNAPSHOT_WATERMARKS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <button
              onClick={() =>
                captureFromVideoElement(peerVideoRef.current, "cam")
              }
              disabled={!peer?.videoTrack || agentTools.capturingSnapshot}
              className="btn"
            >
              {agentTools.capturingSnapshot
                ? "Saving Snapshot..."
                : "Capture Candidate Snapshot"}
            </button>

            {peer?.screenTrack && (
              <button
                onClick={() =>
                  captureFromVideoElement(peerScreenRef.current, "screen")
                }
                disabled={agentTools.capturingSnapshot}
                className="btn"
              >
                Capture Screen Snapshot
              </button>
            )}
          </div>
        )}
      </div>

      <ChatPanel
        messages={room.messages}
        onSend={room.sendChat}
        disabled={!room.connected}
      />
    </div>
  );
}
