import { useCallback, useEffect, useRef, useState } from "react";
import {
  extractApiError,
  finalizeRecording,
  uploadRecordingChunk,
} from "./api";

function drawAspectFit(ctx, videoEl, canvasWidth, canvasHeight) {
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  if (!vw || !vh) return false;

  const scale = Math.min(canvasWidth / vw, canvasHeight / vh);
  const drawW = vw * scale;
  const drawH = vh * scale;
  const dx = (canvasWidth - drawW) / 2;
  const dy = (canvasHeight - drawH) / 2;

  ctx.fillStyle = "#030712";
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);
  ctx.drawImage(videoEl, dx, dy, drawW, drawH);
  return true;
}

/**
 * Agent-only KYC recorder hook.
 * Records ONLY the Candidate's LiveKit video/screen-share stream (never the Agent's screen)
 * along with Candidate & Agent audio, uploading chunks and finalizing to MP4.
 */
export default function useAgentRecorder({
  meetingId,
  candidateScreenTrack,
  candidateVideoTrack,
  candidateAudioTrack,
  localAudioTrack,
  onSaved,
}) {
  const [isRecording, setIsRecording] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordError, setRecordError] = useState("");

  const recorderRef = useRef(null);
  const canvasStreamRef = useRef(null);
  const audioContextRef = useRef(null);
  const drawIntervalRef = useRef(null);
  const timerRef = useRef(null);
  const hiddenVideoRef = useRef(null);
  const attachedTrackRef = useRef(null);
  const startMsRef = useRef(0);
  const chunkIndexRef = useRef(0);
  const pendingUploadsRef = useRef([]);
  const mimeTypeRef = useRef("video/webm");

  const meetingIdRef = useRef(meetingId);
  meetingIdRef.current = meetingId;

  const activeSourceTrack = candidateScreenTrack || candidateVideoTrack || null;
  const activeSourceTrackRef = useRef(activeSourceTrack);
  activeSourceTrackRef.current = activeSourceTrack;

  // Keep the hidden video element synced with Candidate's screen share (preferred) or camera
  useEffect(() => {
    const videoEl = hiddenVideoRef.current;
    if (!isRecording || !videoEl) return;

    if (attachedTrackRef.current && attachedTrackRef.current !== activeSourceTrack) {
      try {
        attachedTrackRef.current.detach(videoEl);
      } catch {
        // ignore
      }
      attachedTrackRef.current = null;
    }

    if (activeSourceTrack && attachedTrackRef.current !== activeSourceTrack) {
      activeSourceTrack.attach(videoEl);
      attachedTrackRef.current = activeSourceTrack;
      videoEl.play().catch(() => {});
    }
  }, [isRecording, activeSourceTrack]);

  const cleanupMedia = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (drawIntervalRef.current) {
      clearInterval(drawIntervalRef.current);
      drawIntervalRef.current = null;
    }
    if (attachedTrackRef.current && hiddenVideoRef.current) {
      try {
        attachedTrackRef.current.detach(hiddenVideoRef.current);
      } catch {
        // ignore
      }
      attachedTrackRef.current = null;
    }
    if (hiddenVideoRef.current) {
      hiddenVideoRef.current.srcObject = null;
      hiddenVideoRef.current = null;
    }
    if (canvasStreamRef.current) {
      canvasStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      canvasStreamRef.current = null;
    }
    if (audioContextRef.current) {
      try {
        audioContextRef.current.close();
      } catch {
        // ignore
      }
      audioContextRef.current = null;
    }
  }, []);

  const stopRecording = useCallback(
    async (shouldFinalize = true) => {
      const recorder = recorderRef.current;
      if (!recorder || recorder.state === "inactive") {
        cleanupMedia();
        setIsRecording(false);
        return;
      }

      await new Promise((resolve) => {
        recorder.onstop = resolve;
        try {
          recorder.stop();
        } catch {
          resolve();
        }
      });

      recorderRef.current = null;
      cleanupMedia();
      setIsRecording(false);

      await Promise.allSettled(pendingUploadsRef.current);
      pendingUploadsRef.current = [];

      const activeId = meetingIdRef.current;
      if (shouldFinalize && activeId) {
        const durationSec = Math.max(
          1,
          Math.round((Date.now() - startMsRef.current) / 1000)
        );
        setFinalizing(true);
        setRecordError("");
        try {
          const result = await finalizeRecording(activeId, {
            durationSec,
            mimeType: mimeTypeRef.current,
          });
          onSaved?.(result);
        } catch (err) {
          setRecordError(extractApiError(err, "Failed to save MP4 recording"));
        } finally {
          setFinalizing(false);
        }
      }
    },
    [cleanupMedia, onSaved]
  );

  const startRecording = useCallback(async () => {
    if (!meetingIdRef.current || isRecording || finalizing) return;
    setRecordError("");

    if (!activeSourceTrackRef.current) {
      setRecordError(
        "Candidate video or screen share must be active before starting recording."
      );
      return;
    }

    if (typeof MediaRecorder === "undefined") {
      setRecordError("MediaRecorder is not supported in this browser.");
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext("2d");

    const videoEl = document.createElement("video");
    videoEl.autoplay = true;
    videoEl.muted = true;
    videoEl.playsInline = true;
    hiddenVideoRef.current = videoEl;

    activeSourceTrackRef.current.attach(videoEl);
    attachedTrackRef.current = activeSourceTrackRef.current;
    await videoEl.play().catch(() => {});

    const drawFrame = () => {
      const hasTrack = Boolean(activeSourceTrackRef.current);
      const drew = hasTrack && drawAspectFit(ctx, videoEl, canvas.width, canvas.height);
      if (!drew) {
        ctx.fillStyle = "#030712";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#9ca3af";
        ctx.font = "24px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(
          "Waiting for Candidate screen / video...",
          canvas.width / 2,
          canvas.height / 2
        );
      }
    };

    drawFrame();
    drawIntervalRef.current = setInterval(drawFrame, 40); // 25 fps

    const canvasStream = canvas.captureStream(25);
    canvasStreamRef.current = canvasStream;
    const mixedTracks = [...canvasStream.getVideoTracks()];

    // Mix Candidate audio + Agent mic audio into the Candidate recording
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      const ctxAudio = new AudioCtx();
      audioContextRef.current = ctxAudio;
      const dest = ctxAudio.createMediaStreamDestination();
      let hasAudio = false;

      const addAudioTrack = (mediaTrack) => {
        if (!mediaTrack) return;
        const src = ctxAudio.createMediaStreamSource(new MediaStream([mediaTrack]));
        src.connect(dest);
        hasAudio = true;
      };

      addAudioTrack(candidateAudioTrack?.mediaStreamTrack);
      addAudioTrack(localAudioTrack?.mediaStreamTrack);

      if (hasAudio) {
        mixedTracks.push(...dest.stream.getAudioTracks());
      }
    }

    const combinedStream = new MediaStream(mixedTracks);
    const preferredTypes = [
      "video/webm;codecs=vp8,opus",
      "video/webm;codecs=vp9,opus",
      "video/webm",
      "video/mp4",
    ];
    const mimeType =
      preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || "";
    mimeTypeRef.current = mimeType || "video/webm";

    const recorder = mimeType
      ? new MediaRecorder(combinedStream, { mimeType })
      : new MediaRecorder(combinedStream);

    chunkIndexRef.current = 0;
    pendingUploadsRef.current = [];
    startMsRef.current = Date.now();
    setRecordingSeconds(0);

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0 && meetingIdRef.current) {
        const idx = chunkIndexRef.current++;
        const uploadPromise = uploadRecordingChunk(meetingIdRef.current, {
          chunkBlob: event.data,
          chunkIndex: idx,
        }).catch((err) => {
          console.warn("Recording chunk upload failed:", err.message);
        });
        pendingUploadsRef.current.push(uploadPromise);
      }
    };

    recorder.start(4000);
    recorderRef.current = recorder;
    setIsRecording(true);

    timerRef.current = setInterval(() => {
      setRecordingSeconds((s) => s + 1);
    }, 1000);
  }, [candidateAudioTrack, finalizing, isRecording, localAudioTrack]);

  useEffect(() => {
    return () => {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      cleanupMedia();
    };
  }, [cleanupMedia]);

  return {
    isRecording,
    finalizing,
    recordingSeconds,
    recordError,
    startRecording,
    stopRecording,
  };
}
