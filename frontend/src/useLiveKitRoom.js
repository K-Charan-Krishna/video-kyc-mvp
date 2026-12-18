import { useCallback, useEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track } from "livekit-client";

const CHAT_TOPIC = "chat";

function parseParticipantRole(metadata) {
  try {
    return JSON.parse(metadata || "{}").role || "PEER";
  } catch {
    return "PEER";
  }
}

/**
 * Minimal React hook around livekit-client Room for 1-to-1 Video KYC
 * with camera, mic, screen sharing, and DataChannel chat.
 */
export default function useLiveKitRoom({ onParticipantChange } = {}) {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [roomId, setRoomId] = useState("");
  const [localVideoTrack, setLocalVideoTrack] = useState(null);
  const [localAudioTrack, setLocalAudioTrack] = useState(null);
  const [localScreenTrack, setLocalScreenTrack] = useState(null);
  const [remoteParticipants, setRemoteParticipants] = useState([]);
  const [micEnabled, setMicEnabled] = useState(true);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [screenShareEnabled, setScreenShareEnabled] = useState(false);
  const [messages, setMessages] = useState([]);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");

  const roomRef = useRef(null);
  const audioElementsRef = useRef(new Map());
  const onParticipantChangeRef = useRef(onParticipantChange);
  onParticipantChangeRef.current = onParticipantChange;

  const syncStateFromRoom = useCallback((room) => {
    if (!room) {
      setLocalVideoTrack(null);
      setLocalAudioTrack(null);
      setLocalScreenTrack(null);
      setRemoteParticipants([]);
      setScreenShareEnabled(false);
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
    setMessages([]);
  }, [cleanupAudioElements]);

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
        cleanupAudioElements();
        setConnected(false);
        setLocalVideoTrack(null);
        setLocalAudioTrack(null);
        setLocalScreenTrack(null);
        setRemoteParticipants([]);
        setScreenShareEnabled(false);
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
    [cleanupAudioElements, leaveRoom, syncStateFromRoom]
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
    const next = !room.localParticipant.isCameraEnabled;
    await room.localParticipant.setCameraEnabled(next);
    syncStateFromRoom(room);
  }, [syncStateFromRoom]);

  const canScreenShare =
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getDisplayMedia);

  const toggleScreenShare = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    setWarning("");
    const next = !room.localParticipant.isScreenShareEnabled;

    if (next && !navigator.mediaDevices?.getDisplayMedia) {
      setWarning(
        "Screen sharing is not supported by this mobile browser (iOS Safari / in-app browsers block getDisplayMedia). Open in Android Chrome or desktop, or show the document on camera."
      );
      return;
    }

    try {
      // Use audio: false (matching mobile-safe getDisplayMedia) so Android Chrome does not fail
      await room.localParticipant.setScreenShareEnabled(next, { audio: false });
      syncStateFromRoom(room);
    } catch (err) {
      if (err?.name === "NotAllowedError" || err?.name === "AbortError") {
        setWarning(
          "Screen share was cancelled or blocked by browser permissions."
        );
      } else {
        setWarning(
          `Screen share failed on this device: ${err?.message || "Not supported"}`
        );
      }
      syncStateFromRoom(room);
    }
  }, [syncStateFromRoom]);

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

  useEffect(() => {
    return () => {
      leaveRoom();
    };
  }, [leaveRoom]);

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
    screenShareEnabled,
    canScreenShare,
    messages,
    error,
    warning,
    joinRoom,
    leaveRoom,
    toggleMic,
    toggleCamera,
    toggleScreenShare,
    sendChat,
  };
}
