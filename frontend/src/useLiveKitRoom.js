import { useCallback, useEffect, useRef, useState } from "react";
import { LocalVideoTrack, Room, RoomEvent, Track } from "livekit-client";

const CHAT_TOPIC = "chat";
const DOC_UPLOAD_TOPIC = "doc-uploaded";

function isMobileUserAgent() {
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
}

function parseParticipantRole(metadata) {
  try {
    return JSON.parse(metadata || "{}").role || "PEER";
  } catch {
    return "PEER";
  }
}

function detectFacingModeFromTrack(mediaStreamTrack, fallback = "user") {
  if (!mediaStreamTrack) return fallback;
  const settings = mediaStreamTrack.getSettings?.() || {};
  if (settings.facingMode === "environment" || settings.facingMode === "user") {
    return settings.facingMode;
  }
  const label = (mediaStreamTrack.label || "").toLowerCase();
  if (/\b(back|rear|environment|world)\b/.test(label)) {
    return "environment";
  }
  if (/\b(front|user|selfie|facetime)\b/.test(label)) {
    return "user";
  }
  return fallback;
}

function drawRotatedImageFit(ctx, img, canvasWidth, canvasHeight, rotationDeg) {
  ctx.fillStyle = "#030712";
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;

  const rad = (rotationDeg * Math.PI) / 180;
  const swapped = rotationDeg % 180 !== 0;
  const targetW = swapped ? ih : iw;
  const targetH = swapped ? iw : ih;
  const scale = Math.min(canvasWidth / targetW, canvasHeight / targetH);

  ctx.save();
  ctx.translate(canvasWidth / 2, canvasHeight / 2);
  ctx.rotate(rad);
  ctx.drawImage(
    img,
    (-iw * scale) / 2,
    (-ih * scale) / 2,
    iw * scale,
    ih * scale
  );
  ctx.restore();
}

/**
 * Minimal React hook around livekit-client Room for 1-to-1 Video KYC
 * with camera, mic, camera flip (front/back), screen/document sharing, and DataChannel chat.
 */
export default function useLiveKitRoom({
  onParticipantChange,
  onDocumentUploaded,
} = {}) {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [roomId, setRoomId] = useState("");
  const [localVideoTrack, setLocalVideoTrack] = useState(null);
  const [localAudioTrack, setLocalAudioTrack] = useState(null);
  const [localScreenTrack, setLocalScreenTrack] = useState(null);
  const [remoteParticipants, setRemoteParticipants] = useState([]);
  const [micEnabled, setMicEnabled] = useState(true);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [cameraFacingMode, setCameraFacingMode] = useState("user");
  const [switchingCamera, setSwitchingCamera] = useState(false);
  const [videoDeviceCount, setVideoDeviceCount] = useState(0);
  const [screenShareEnabled, setScreenShareEnabled] = useState(false);
  const [screenShareKind, setScreenShareKind] = useState(null); // "display" | "image" | null
  const [sharedImageRotation, setSharedImageRotation] = useState(0);
  const [messages, setMessages] = useState([]);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");

  const roomRef = useRef(null);
  const audioElementsRef = useRef(new Map());
  const switchingCameraRef = useRef(false);
  const imageShareRef = useRef(null);
  const imageRotationRef = useRef(0);
  const displayTrackCleanupRef = useRef(null);
  const onParticipantChangeRef = useRef(onParticipantChange);
  onParticipantChangeRef.current = onParticipantChange;
  const onDocumentUploadedRef = useRef(onDocumentUploaded);
  onDocumentUploadedRef.current = onDocumentUploaded;

  const refreshVideoDevices = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((d) => d.kind === "videoinput");
      setVideoDeviceCount(videoInputs.length);
      return videoInputs;
    } catch {
      return [];
    }
  }, []);

  const cleanupImageShare = useCallback(() => {
    const active = imageShareRef.current;
    imageShareRef.current = null;
    if (!active) return;
    if (active.intervalId) {
      clearInterval(active.intervalId);
    }
    if (active.mediaTrack) {
      try {
        active.mediaTrack.stop();
      } catch {
        // ignore
      }
    }
    if (active.objectUrl) {
      try {
        URL.revokeObjectURL(active.objectUrl);
      } catch {
        // ignore
      }
    }
    imageRotationRef.current = 0;
    setSharedImageRotation(0);
  }, []);

  const cleanupDisplayShare = useCallback(() => {
    const cleanup = displayTrackCleanupRef.current;
    displayTrackCleanupRef.current = null;
    if (cleanup) {
      try {
        cleanup();
      } catch {
        // ignore
      }
    }
  }, []);

  const syncStateFromRoom = useCallback((room) => {
    if (!room) {
      setLocalVideoTrack(null);
      setLocalAudioTrack(null);
      setLocalScreenTrack(null);
      setRemoteParticipants([]);
      setScreenShareEnabled(false);
      setScreenShareKind(null);
      return;
    }

    const camPub = room.localParticipant.getTrackPublication(Track.Source.Camera);
    const micPub = room.localParticipant.getTrackPublication(
      Track.Source.Microphone
    );
    const screenPub = room.localParticipant.getTrackPublication(
      Track.Source.ScreenShare
    );
    const activeLocalScreen =
      screenPub?.track &&
      !screenPub.isMuted &&
      screenPub.track.mediaStreamTrack?.readyState !== "ended"
        ? screenPub.track
        : null;

    setLocalVideoTrack(camPub?.track || null);
    setLocalAudioTrack(micPub?.track || null);
    setLocalScreenTrack(activeLocalScreen);
    setMicEnabled(room.localParticipant.isMicrophoneEnabled);
    setCameraEnabled(room.localParticipant.isCameraEnabled);
    setScreenShareEnabled(Boolean(activeLocalScreen));
    if (!activeLocalScreen) {
      setScreenShareKind(null);
    }
    if (camPub?.track?.mediaStreamTrack) {
      setCameraFacingMode((prev) =>
        detectFacingModeFromTrack(camPub.track.mediaStreamTrack, prev)
      );
    }

    const remotes = Array.from(room.remoteParticipants.values()).map((p) => {
      const videoPubs = Array.from(p.videoTrackPublications.values()).filter(
        (pub) =>
          pub.track &&
          pub.isSubscribed &&
          !pub.isMuted &&
          pub.track.mediaStreamTrack?.readyState !== "ended"
      );
      const audioPubs = Array.from(p.audioTrackPublications.values()).filter(
        (pub) => pub.track && pub.isSubscribed
      );
      const cameraPub =
        videoPubs.find((pub) => pub.source === Track.Source.Camera) ||
        videoPubs.find((pub) => pub.source !== Track.Source.ScreenShare);
      const remoteScreenPub = videoPubs.find(
        (pub) => pub.source === Track.Source.ScreenShare
      );
      const micRemotePub =
        audioPubs.find((pub) => pub.source === Track.Source.Microphone) ||
        audioPubs[0];

      return {
        sid: p.sid,
        identity: p.identity,
        name: p.name || p.identity,
        role: parseParticipantRole(p.metadata),
        videoTrack: cameraPub?.track || null,
        screenTrack: remoteScreenPub?.track || null,
        audioTrack: micRemotePub?.track || null,
      };
    });

    setRemoteParticipants(remotes);
  }, []);

  const cleanupAudioElements = useCallback(() => {
    audioElementsRef.current.forEach((el) => {
      try {
        el.remove();
      } catch {
        // ignore
      }
    });
    audioElementsRef.current.clear();
  }, []);

  const leaveRoom = useCallback(async () => {
    cleanupImageShare();
    cleanupDisplayShare();
    const room = roomRef.current;
    roomRef.current = null;
    if (room) {
      try {
        await room.disconnect();
      } catch {
        // ignore
      }
    }
    cleanupAudioElements();
    setConnected(false);
    setRoomId("");
    setLocalVideoTrack(null);
    setLocalAudioTrack(null);
    setLocalScreenTrack(null);
    setRemoteParticipants([]);
    setScreenShareEnabled(false);
    setScreenShareKind(null);
    setMessages([]);
  }, [cleanupAudioElements, cleanupDisplayShare, cleanupImageShare]);

  const joinRoom = useCallback(
    async ({ livekitUrl, livekitToken, roomName }) => {
      if (roomRef.current) {
        await leaveRoom();
      }
      setError("");
      setWarning("");
      setMessages([]);
      setConnecting(true);

      const room = new Room({
        adaptiveStream: true,
        dynacast: true,
      });

      const refresh = () => syncStateFromRoom(room);

      room.on(RoomEvent.ParticipantConnected, () => {
        refresh();
        onParticipantChangeRef.current?.();
      });
      room.on(RoomEvent.ParticipantDisconnected, () => {
        refresh();
        onParticipantChangeRef.current?.();
      });
      room.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach();
          el.autoplay = true;
          document.body.appendChild(el);
          audioElementsRef.current.set(track.sid, el);
        }
        refresh();
      });
      room.on(RoomEvent.TrackUnsubscribed, (track) => {
        if (track.kind === Track.Kind.Audio) {
          track.detach().forEach((el) => el.remove());
          audioElementsRef.current.delete(track.sid);
        }
        refresh();
      });
      room.on(RoomEvent.TrackPublished, refresh);
      room.on(RoomEvent.TrackUnpublished, (pub) => {
        if (pub?.track?.kind === Track.Kind.Audio) {
          pub.track.detach().forEach((el) => el.remove());
          audioElementsRef.current.delete(pub.track.sid);
        }
        refresh();
      });
      room.on(RoomEvent.LocalTrackPublished, refresh);
      room.on(RoomEvent.LocalTrackUnpublished, refresh);
      room.on(RoomEvent.TrackMuted, refresh);
      room.on(RoomEvent.TrackUnmuted, refresh);
      room.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
        if (topic === DOC_UPLOAD_TOPIC) {
          try {
            const docPayload = JSON.parse(new TextDecoder().decode(payload));
            onDocumentUploadedRef.current?.(docPayload);
          } catch {
            // ignore malformed payload
          }
          return;
        }
        if (topic && topic !== CHAT_TOPIC) return;
        try {
          const decoded = JSON.parse(new TextDecoder().decode(payload));
          if (!decoded?.text) return;
          setMessages((prev) => [
            ...prev,
            {
              id: decoded.id || `${Date.now()}-${Math.random()}`,
              senderName:
                decoded.senderName || participant?.name || participant?.identity || "Peer",
              senderRole:
                decoded.senderRole || parseParticipantRole(participant?.metadata),
              text: decoded.text,
              timestamp: decoded.timestamp || Date.now(),
              isSelf: false,
            },
          ]);
        } catch {
          // ignore malformed data payloads
        }
      });
      room.on(RoomEvent.Disconnected, () => {
        cleanupImageShare();
        cleanupDisplayShare();
        cleanupAudioElements();
        setConnected(false);
        setLocalVideoTrack(null);
        setLocalAudioTrack(null);
        setLocalScreenTrack(null);
        setRemoteParticipants([]);
        setScreenShareEnabled(false);
        setScreenShareKind(null);
      });

      try {
        await room.connect(livekitUrl, livekitToken);
        roomRef.current = room;
        setRoomId(roomName || room.name || "");
        setConnected(true);

        try {
          await room.localParticipant.enableCameraAndMicrophone();
        } catch (mediaErr) {
          setWarning(
            `Joined room, but camera/mic could not start: ${mediaErr.message}`
          );
        }
        await refreshVideoDevices();
        refresh();
      } catch (err) {
        setError(err?.message || "Failed to connect to LiveKit room");
        try {
          await room.disconnect();
        } catch {
          // ignore
        }
      } finally {
        setConnecting(false);
      }
    },
    [
      cleanupAudioElements,
      cleanupDisplayShare,
      cleanupImageShare,
      leaveRoom,
      refreshVideoDevices,
      syncStateFromRoom,
    ]
  );

  const toggleMic = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    const next = !room.localParticipant.isMicrophoneEnabled;
    await room.localParticipant.setMicrophoneEnabled(next);
    syncStateFromRoom(room);
  }, [syncStateFromRoom]);

  const toggleCamera = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    setWarning("");
    const next = !room.localParticipant.isCameraEnabled;
    try {
      if (next) {
        await room.localParticipant.setCameraEnabled(true, {
          facingMode: cameraFacingMode,
          deviceId: {},
        });
      } else {
        await room.localParticipant.setCameraEnabled(false);
      }
    } catch (err) {
      setWarning(`Could not toggle camera: ${err?.message || "Unknown error"}`);
    }
    syncStateFromRoom(room);
  }, [cameraFacingMode, syncStateFromRoom]);

  const switchCamera = useCallback(
    async (preferredFacing) => {
      const room = roomRef.current;
      if (!room || switchingCameraRef.current) return false;
      if (!navigator.mediaDevices?.getUserMedia) {
        setWarning("Camera switching is not supported in this browser.");
        return false;
      }

      switchingCameraRef.current = true;
      setSwitchingCamera(true);
      setWarning("");

      const nextFacing =
        preferredFacing === "user" || preferredFacing === "environment"
          ? preferredFacing
          : cameraFacingMode === "environment"
          ? "user"
          : "environment";

      try {
        const camPub = room.localParticipant.getTrackPublication(
          Track.Source.Camera
        );

        // If camera is currently off/unpublished, enable it directly with target facingMode
        if (!camPub?.track || !room.localParticipant.isCameraEnabled) {
          await room.localParticipant.setCameraEnabled(true, {
            facingMode: nextFacing,
            deviceId: {},
          });
          setCameraFacingMode(nextFacing);
          await refreshVideoDevices();
          syncStateFromRoom(room);
          return true;
        }

        const currentMediaTrack = camPub.track.mediaStreamTrack;
        const currentSettings = currentMediaTrack?.getSettings?.() || {};
        const currentDeviceId = currentSettings.deviceId;
        const videoInputs = await refreshVideoDevices();

        let targetDevice = null;
        if (videoInputs.length >= 2) {
          const wantEnv = nextFacing === "environment";
          targetDevice =
            videoInputs.find((d) => {
              if (d.deviceId === currentDeviceId) return false;
              const lbl = (d.label || "").toLowerCase();
              return wantEnv
                ? /\b(back|rear|environment|world)\b/.test(lbl)
                : /\b(front|user|selfie|facetime)\b/.test(lbl);
            }) || null;

          if (!targetDevice) {
            const idx = videoInputs.findIndex(
              (d) => d.deviceId === currentDeviceId
            );
            const nextIdx = idx >= 0 ? (idx + 1) % videoInputs.length : 1;
            targetDevice = videoInputs[nextIdx];
          }
        }

        const tryAcquire = async () => {
          const attempts = [
            {
              facingMode: { exact: nextFacing },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
          ];
          if (targetDevice?.deviceId) {
            attempts.push({
              deviceId: { exact: targetDevice.deviceId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            });
          }
          attempts.push({
            facingMode: nextFacing,
            width: { ideal: 1280 },
            height: { ideal: 720 },
          });

          let lastErr = null;
          for (const videoConstraint of attempts) {
            try {
              const stream = await navigator.mediaDevices.getUserMedia({
                video: videoConstraint,
                audio: false,
              });
              const track = stream.getVideoTracks()[0];
              if (track) return track;
            } catch (err) {
              lastErr = err;
              if (
                err?.name === "NotReadableError" ||
                err?.name === "AbortError"
              ) {
                throw err;
              }
            }
          }
          throw lastErr || new Error("No alternate camera available");
        };

        let newMediaTrack = null;
        let stoppedCurrent = false;
        try {
          newMediaTrack = await tryAcquire();
        } catch (err) {
          if (
            err?.name === "NotReadableError" ||
            err?.name === "AbortError"
          ) {
            // Mobile browsers often lock camera hardware until the current track stops
            try {
              currentMediaTrack?.stop();
              stoppedCurrent = true;
            } catch {
              // ignore
            }
            await new Promise((r) => setTimeout(r, 150));
            try {
              newMediaTrack = await tryAcquire();
            } catch (retryErr) {
              // Restore previous camera so candidate isn't left without video
              try {
                const restoreStream = await navigator.mediaDevices.getUserMedia({
                  video: currentDeviceId
                    ? { deviceId: { exact: currentDeviceId } }
                    : { facingMode: cameraFacingMode },
                  audio: false,
                });
                const restoreTrack = restoreStream.getVideoTracks()[0];
                if (restoreTrack) {
                  await camPub.track.replaceTrack(restoreTrack, {
                    userProvidedTrack: false,
                  });
                }
              } catch {
                // ignore restore failure
              }
              throw retryErr;
            }
          } else {
            throw err;
          }
        }

        const newSettings = newMediaTrack.getSettings?.() || {};
        if (
          !stoppedCurrent &&
          videoInputs.length <= 1 &&
          currentDeviceId &&
          newSettings.deviceId === currentDeviceId
        ) {
          newMediaTrack.stop();
          setWarning("Only one camera was detected on this device.");
          return false;
        }

        await camPub.track.replaceTrack(newMediaTrack, {
          userProvidedTrack: false,
        });

        const resolvedFacing = detectFacingModeFromTrack(
          newMediaTrack,
          nextFacing
        );
        setCameraFacingMode(resolvedFacing);
        await refreshVideoDevices();
        syncStateFromRoom(room);
        return true;
      } catch (err) {
        setWarning(
          `Could not switch camera: ${err?.message || "No alternate camera available"}`
        );
        syncStateFromRoom(room);
        return false;
      } finally {
        switchingCameraRef.current = false;
        setSwitchingCamera(false);
      }
    },
    [cameraFacingMode, refreshVideoDevices, syncStateFromRoom]
  );

  const canScreenShare =
    typeof navigator !== "undefined" &&
    !isMobileUserAgent() &&
    Boolean(navigator.mediaDevices?.getDisplayMedia);

  const stopScreenShare = useCallback(async () => {
    const room = roomRef.current;
    cleanupImageShare();
    cleanupDisplayShare();
    if (!room) return;

    try {
      const pub = room.localParticipant.getTrackPublication(
        Track.Source.ScreenShare
      );
      if (pub?.track) {
        await room.localParticipant.unpublishTrack(pub.track, true);
      } else if (room.localParticipant.isScreenShareEnabled) {
        await room.localParticipant.setScreenShareEnabled(false);
      }
    } catch {
      // ignore unpublish errors
    }
    setScreenShareKind(null);
    syncStateFromRoom(room);
  }, [cleanupDisplayShare, cleanupImageShare, syncStateFromRoom]);

  const startImageScreenShare = useCallback(
    async (file) => {
      const room = roomRef.current;
      if (!room || !file) return false;
      setWarning("");

      if (!file.type?.startsWith("image/")) {
        setWarning(
          "Please choose an image or screenshot (JPG, PNG, WebP). For physical documents, you can also switch to the Back Camera."
        );
        return false;
      }

      const canvas = document.createElement("canvas");
      if (typeof canvas.captureStream !== "function") {
        setWarning(
          "Canvas stream capture is not supported by this browser. Try switching to Back Camera to show the document."
        );
        return false;
      }

      await stopScreenShare();

      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error("Could not load selected image"));
          el.src = objectUrl;
        });

        canvas.width = 1280;
        canvas.height = 720;
        const ctx = canvas.getContext("2d");
        imageRotationRef.current = 0;
        setSharedImageRotation(0);

        const redraw = () => {
          drawRotatedImageFit(
            ctx,
            img,
            canvas.width,
            canvas.height,
            imageRotationRef.current
          );
        };
        redraw();

        // Redraw periodically so mobile WebRTC encoders (especially iOS Safari) keep streaming frames
        const intervalId = setInterval(redraw, 250);
        const stream = canvas.captureStream(10);
        const mediaTrack = stream.getVideoTracks()[0];
        if (!mediaTrack) {
          clearInterval(intervalId);
          throw new Error("Could not create video stream from image");
        }
        if ("contentHint" in mediaTrack) {
          mediaTrack.contentHint = "detail";
        }

        const localTrack = new LocalVideoTrack(mediaTrack, undefined, false);
        localTrack.source = Track.Source.ScreenShare;

        imageShareRef.current = {
          intervalId,
          mediaTrack,
          objectUrl,
          redraw,
        };

        await room.localParticipant.publishTrack(localTrack, {
          source: Track.Source.ScreenShare,
          name: "screen",
          simulcast: false,
        });

        setScreenShareKind("image");
        syncStateFromRoom(room);
        return true;
      } catch (err) {
        cleanupImageShare();
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // ignore
        }
        setWarning(
          `Could not share image: ${err?.message || "Unsupported file"}`
        );
        syncStateFromRoom(room);
        return false;
      }
    },
    [cleanupImageShare, stopScreenShare, syncStateFromRoom]
  );

  const rotateSharedImage = useCallback(() => {
    const active = imageShareRef.current;
    if (!active) return;
    const next = (imageRotationRef.current + 90) % 360;
    imageRotationRef.current = next;
    setSharedImageRotation(next);
    active.redraw?.();
  }, []);

  const toggleScreenShare = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return { started: false };
    setWarning("");

    if (room.localParticipant.isScreenShareEnabled) {
      await stopScreenShare();
      return { started: false, stopped: true };
    }

    if (isMobileUserAgent() || !navigator.mediaDevices?.getDisplayMedia) {
      return { started: false, needsMobileFallback: true };
    }

    try {
      // Use audio: false (matching mobile-safe getDisplayMedia) so browsers don't fail on tab audio
      await room.localParticipant.setScreenShareEnabled(true, { audio: false });
      setScreenShareKind("display");
      syncStateFromRoom(room);
      return { started: true, kind: "display" };
    } catch (err) {
      if (err?.name === "NotAllowedError" || err?.name === "AbortError") {
        // On narrow mobile viewports (e.g. mobile browser/emulation), fall back to mobile doc/image sharing
        if (typeof window !== "undefined" && window.innerWidth < 900) {
          syncStateFromRoom(room);
          return { started: false, needsMobileFallback: true };
        }
        setWarning(
          "Screen share was cancelled or blocked by browser permissions."
        );
        syncStateFromRoom(room);
        return { started: false, cancelled: true };
      }

      // Fallback to raw getDisplayMedia({ video: true, audio: false }) for mobile Chrome devices
      // where LiveKit's default 1080p30/extra constraints trigger OverconstrainedError/TypeError
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: false,
        });
        const mediaTrack = stream.getVideoTracks()[0];
        if (!mediaTrack) {
          throw new Error("No video track from getDisplayMedia");
        }
        const onEnded = () => {
          stopScreenShare();
        };
        mediaTrack.addEventListener("ended", onEnded);
        displayTrackCleanupRef.current = () => {
          mediaTrack.removeEventListener("ended", onEnded);
          mediaTrack.stop();
        };

        const localTrack = new LocalVideoTrack(mediaTrack, undefined, false);
        localTrack.source = Track.Source.ScreenShare;
        await room.localParticipant.publishTrack(localTrack, {
          source: Track.Source.ScreenShare,
          name: "screen",
        });
        setScreenShareKind("display");
        syncStateFromRoom(room);
        return { started: true, kind: "display" };
      } catch (fallbackErr) {
        if (
          fallbackErr?.name === "NotAllowedError" ||
          fallbackErr?.name === "AbortError"
        ) {
          setWarning(
            "Screen share was cancelled or blocked by browser permissions."
          );
          syncStateFromRoom(room);
          return { started: false, cancelled: true };
        }
        syncStateFromRoom(room);
        return { started: false, needsMobileFallback: true };
      }
    }
  }, [stopScreenShare, syncStateFromRoom]);

  const sendChat = useCallback(async (rawText) => {
    const room = roomRef.current;
    const text = String(rawText || "").trim();
    if (!room || !text) return false;

    const senderName =
      room.localParticipant.name || room.localParticipant.identity || "You";
    const senderRole = parseParticipantRole(room.localParticipant.metadata);
    const payloadObj = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      senderName,
      senderRole,
      text,
      timestamp: Date.now(),
    };

    const bytes = new TextEncoder().encode(JSON.stringify(payloadObj));
    await room.localParticipant.publishData(bytes, {
      reliable: true,
      topic: CHAT_TOPIC,
    });

    setMessages((prev) => [...prev, { ...payloadObj, isSelf: true }]);
    return true;
  }, []);

  const notifyDocumentUploaded = useCallback(async (docInfo) => {
    const room = roomRef.current;
    if (!room || !docInfo) return;
    const bytes = new TextEncoder().encode(JSON.stringify(docInfo));
    await room.localParticipant.publishData(bytes, {
      reliable: true,
      topic: DOC_UPLOAD_TOPIC,
    });
  }, []);

  const clearWarning = useCallback(() => {
    setWarning("");
  }, []);

  useEffect(() => {
    refreshVideoDevices();
    const mediaDevices =
      typeof navigator !== "undefined" ? navigator.mediaDevices : null;
    mediaDevices?.addEventListener?.("devicechange", refreshVideoDevices);
    return () => {
      mediaDevices?.removeEventListener?.("devicechange", refreshVideoDevices);
      leaveRoom();
    };
  }, [leaveRoom, refreshVideoDevices]);

  return {
    connected,
    connecting,
    roomId,
    localVideoTrack,
    localAudioTrack,
    localScreenTrack,
    remoteParticipants,
    micEnabled,
    cameraEnabled,
    cameraFacingMode,
    switchingCamera,
    videoDeviceCount,
    screenShareEnabled,
    screenShareKind,
    sharedImageRotation,
    canScreenShare,
    messages,
    error,
    warning,
    joinRoom,
    leaveRoom,
    toggleMic,
    toggleCamera,
    switchCamera,
    toggleScreenShare,
    stopScreenShare,
    startImageScreenShare,
    rotateSharedImage,
    sendChat,
    notifyDocumentUploaded,
    clearWarning,
  };
}
