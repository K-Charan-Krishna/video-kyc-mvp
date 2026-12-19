import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  extractApiError,
  getCandidateLiveKitToken,
  getCandidateSession,
  uploadCandidateDocument,
} from "../api";
import ChatPanel from "../components/ChatPanel";
import {
  CallEndIcon,
  CamOffIcon,
  CamOnIcon,
  ChatIcon,
  CheckCircleIcon,
  FlipCameraIcon,
  GeoIcon,
  JoinCallIcon,
  MicIcon,
  MicOffIcon,
  RotateIcon,
  ScreenShareIcon,
  SecurityIcon,
  StopScreenShareIcon,
  SwapIcon,
  UploadImageIcon,
} from "../components/KycIcons";
import VideoTile from "../components/VideoTile";
import useLiveKitRoom from "../useLiveKitRoom";

let googleMapsPromise = null;

function loadGoogleMapsScript(apiKey) {
  if (!apiKey) return Promise.resolve(null);
  if (window.google?.maps) return Promise.resolve(window.google.maps);
  if (googleMapsPromise) return googleMapsPromise;

  googleMapsPromise = new Promise((resolve, reject) => {
    window.initMap = () => {
      resolve(window.google?.maps || null);
    };

    const existing = document.querySelector('script[data-google-maps="true"]');
    if (existing) return;

    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(
      apiKey
    )}&callback=initMap&v=weekly`;
    script.async = true;
    script.defer = true;
    script.dataset.googleMaps = "true";
    script.onerror = () => {
      googleMapsPromise = null;
      reject(new Error("Failed to load Google Maps script"));
    };
    document.head.appendChild(script);
  });

  return googleMapsPromise;
}

function parseInviteInput(rawValue) {
  const val = String(rawValue || "").trim();
  if (!val) return { meetingId: "", token: "" };
  try {
    const url = new URL(val);
    const parts = url.pathname.split("/").filter(Boolean);
    const parsedId = parts[parts.length - 1] || url.searchParams.get("meetingId") || "";
    const parsedToken = url.searchParams.get("token") || "";
    return { meetingId: parsedId, token: parsedToken };
  } catch {
    return { meetingId: val, token: "" };
  }
}

function useViewportSize() {
  const [viewport, setViewport] = useState(() => {
    const w = typeof window !== "undefined" ? window.innerWidth : 1280;
    return {
      isMobile: w < 900,
      isTablet: w >= 900 && w < 1200,
    };
  });

  useEffect(() => {
    const update = () => {
      const w = window.innerWidth;
      setViewport({
        isMobile: w < 900,
        isTablet: w >= 900 && w < 1200,
      });
    };
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  return viewport;
}

export default function CandidatePage() {
  const { isMobile, isTablet } = useViewportSize();
  const { meetingId: paramMeetingId } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const meetingId = paramMeetingId || searchParams.get("meetingId") || "";
  const token = searchParams.get("token") || "";

  // Manual entry state when visiting /candidate without params
  const [entryInviteUrl, setEntryInviteUrl] = useState("");
  const [entryMeetingId, setEntryMeetingId] = useState("");
  const [entryToken, setEntryToken] = useState("");

  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  // Pre-join checks: Terms & Conditions + GPS Location + Google Maps
  const [consentChecked, setConsentChecked] = useState(false);
  const [gpsCoords, setGpsCoords] = useState(null);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [gpsError, setGpsError] = useState("");
  const [mapsReady, setMapsReady] = useState(Boolean(window.google?.maps));

  // Dynamic responsive call UI state
  const [swapMobileVideos, setSwapMobileVideos] = useState(false);
  const [mobileScreenMain, setMobileScreenMain] = useState(false);
  const [candidatePrimaryDesktop, setCandidatePrimaryDesktop] = useState(isTablet);
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [mobileShareOpen, setMobileShareOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [copiedLink, setCopiedLink] = useState(false);
  const [dismissedBanner, setDismissedBanner] = useState(false);
  const [docCategory, setDocCategory] = useState("IDENTITY_PROOF");
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [uploadedDocs, setUploadedDocs] = useState([]);

  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markerInstanceRef = useRef(null);
  const touchStartRef = useRef(null);
  const imageInputRef = useRef(null);
  const docUploadInputRef = useRef(null);
  const prevMsgCountRef = useRef(0);

  useEffect(() => {
    setCandidatePrimaryDesktop(isTablet);
  }, [isTablet]);

  const room = useLiveKitRoom();

  const loadSession = useCallback(async () => {
    if (!meetingId || !token) return;
    setLoading(true);
    setErrorMessage("");
    try {
      const data = await getCandidateSession(meetingId, token);
      setSession(data);
      if (data.privacyConsentAccepted) {
        setConsentChecked(true);
      }
      if (
        data.candidateGps &&
        typeof data.candidateGps.latitude === "number" &&
        typeof data.candidateGps.longitude === "number"
      ) {
        setGpsCoords(data.candidateGps);
      }

      const apiKey =
        data.googleMapsApiKey || import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "";
      if (apiKey) {
        loadGoogleMapsScript(apiKey)
          .then((maps) => {
            if (maps) setMapsReady(true);
          })
          .catch(() => {
            // Non-fatal: browser GPS still works without Google Maps UI
          });
      }
    } catch (err) {
      setErrorMessage(
        extractApiError(err, "Invalid or expired Video KYC meeting link")
      );
    } finally {
      setLoading(false);
    }
  }, [meetingId, token]);

  useEffect(() => {
    loadSession();
  }, [loadSession]);

  // Render Google Map pin and reverse-geocode readable address whenever GPS + Maps are ready
  useEffect(() => {
    if (
      !mapsReady ||
      !gpsCoords ||
      !mapContainerRef.current ||
      !window.google?.maps ||
      room.connected
    ) {
      return;
    }

    const position = {
      lat: Number(gpsCoords.latitude),
      lng: Number(gpsCoords.longitude),
    };

    if (!mapInstanceRef.current) {
      mapInstanceRef.current = new window.google.maps.Map(
        mapContainerRef.current,
        {
          center: position,
          zoom: 16,
          mapTypeControl: false,
          streetViewControl: false,
        }
      );
      markerInstanceRef.current = new window.google.maps.Marker({
        position,
        map: mapInstanceRef.current,
        title: "Candidate Location",
      });
    } else {
      mapInstanceRef.current.setCenter(position);
      markerInstanceRef.current?.setPosition(position);
    }

    if (!gpsCoords.address) {
      const geocoder = new window.google.maps.Geocoder();
      geocoder.geocode({ location: position }, (results, status) => {
        if (status === "OK" && results?.[0]?.formatted_address) {
          setGpsCoords((prev) =>
            prev ? { ...prev, address: results[0].formatted_address } : prev
          );
        }
      });
    }
  }, [mapsReady, gpsCoords, room.connected]);

  // Track unread chat messages on mobile when chat dialog is closed
  useEffect(() => {
    const count = room.messages.length;
    if (count > prevMsgCountRef.current) {
      const latest = room.messages[count - 1];
      if (isMobile && !mobileChatOpen && latest && !latest.isSelf) {
        setUnreadCount((c) => c + (count - prevMsgCountRef.current));
      }
    }
    prevMsgCountRef.current = count;
  }, [room.messages, isMobile, mobileChatOpen]);

  // Reset mobile screen focus when screen share ends
  const activeScreenTrack =
    room.localScreenTrack || room.remoteParticipants[0]?.screenTrack || null;
  useEffect(() => {
    if (!activeScreenTrack) {
      setMobileScreenMain(false);
    }
  }, [activeScreenTrack]);

  // Reset dismissed alert banner whenever warning/error changes
  useEffect(() => {
    if (room.error || room.warning || errorMessage) {
      setDismissedBanner(false);
    }
  }, [room.error, room.warning, errorMessage]);

  const handleTouchStart = (e) => {
    const t = e.touches?.[0];
    if (t) touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleTouchEnd = (onSwipe) => (e) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const t = e.changedTouches?.[0];
    if (!start || !t) return;
    const dx = Math.abs(t.clientX - start.x);
    const dy = Math.abs(t.clientY - start.y);
    if (dx > 50 || dy > 60) {
      onSwipe();
    }
  };

  const handleEnableGps = () => {
    setGpsError("");
    if (!navigator.geolocation) {
      setGpsError("Geolocation is not supported by this browser.");
      return;
    }

    setGpsLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsCoords({
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
          accuracyMeters: Math.round(pos.coords.accuracy),
          address: "",
        });
        setGpsLoading(false);
      },
      (err) => {
        setGpsLoading(false);
        setGpsError(
          `Location permission required: ${err.message}. Please allow GPS/Location access in your browser.`
        );
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  };

  const canJoinCall = Boolean(consentChecked && gpsCoords);

  const handleJoinRoom = async () => {
    if (!canJoinCall || room.connecting) return;
    setErrorMessage("");
    try {
      const res = await getCandidateLiveKitToken(meetingId, {
        token,
        consentAccepted: consentChecked,
        latitude: gpsCoords.latitude,
        longitude: gpsCoords.longitude,
        accuracyMeters: gpsCoords.accuracyMeters,
        address: gpsCoords.address || "",
      });
      if (res.meeting?.candidateGps?.address) {
        setGpsCoords(res.meeting.candidateGps);
      }
      await room.joinRoom({
        livekitUrl: res.livekitUrl,
        livekitToken: res.livekitToken,
        roomName: res.roomId,
      });
    } catch (err) {
      setErrorMessage(extractApiError(err, "Could not join Video KYC room"));
    }
  };

  const handleScreenShareClick = async () => {
    if (isMobile && !room.screenShareEnabled && !room.canScreenShare) {
      setMobileShareOpen(true);
      return;
    }
    const res = await room.toggleScreenShare();
    if (res?.needsMobileFallback) {
      setMobileShareOpen(true);
    } else if (res?.started || res?.stopped) {
      setMobileShareOpen(false);
    }
  };

  const handleImageFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const ok = await room.startImageScreenShare(file);
    if (ok) {
      setMobileShareOpen(false);
    }
  };

  const handleDocUploadChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploadingDoc(true);
    setErrorMessage("");
    try {
      const saved = await uploadCandidateDocument(meetingId, {
        token,
        file,
        category: docCategory,
      });
      setUploadedDocs((prev) => [...prev, saved]);
      await room.notifyDocumentUploaded(saved);
      setMobileShareOpen(false);
    } catch (err) {
      setErrorMessage(extractApiError(err, "Document upload failed"));
    } finally {
      setUploadingDoc(false);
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

  const agentPeer = room.remoteParticipants[0] || null;
  const extraAgents = room.remoteParticipants.slice(1);

  // 1. Entry view when visiting /candidate without meetingId & token
  if (!meetingId || !token) {
    return (
      <div className="kyc-page-bg">
        <div className="kyc-entry-wrap">
          <div className="kyc-card kyc-entry-card">
            <div className="kyc-entry-header">
              <div className="kyc-brand-icon">
                <SecurityIcon size={30} />
              </div>
              <div>
                <h2 className="kyc-title">Video KYC Verification Portal</h2>
                <p className="muted kyc-subtitle">
                  Paste the invite link or enter your Meeting ID &amp; Access Token to join your verification room.
                </p>
              </div>
            </div>

            <div className="kyc-divider" />

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!entryMeetingId.trim() || !entryToken.trim()) return;
                navigate(
                  `/candidate/${encodeURIComponent(
                    entryMeetingId.trim()
                  )}?token=${encodeURIComponent(entryToken.trim())}`
                );
              }}
              className="kyc-form-stack"
            >
              <label className="kyc-field">
                <span>Paste Invite Link (Optional)</span>
                <input
                  type="text"
                  placeholder="https://.../candidate/LK-XXXX?token=..."
                  value={entryInviteUrl}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEntryInviteUrl(val);
                    const parsed = parseInviteInput(val);
                    if (parsed.meetingId) setEntryMeetingId(parsed.meetingId);
                    if (parsed.token) setEntryToken(parsed.token);
                  }}
                />
              </label>

              <label className="kyc-field">
                <span>Meeting ID</span>
                <input
                  type="text"
                  placeholder="e.g. LK-A1B2C3D4"
                  value={entryMeetingId}
                  onChange={(e) => setEntryMeetingId(e.target.value)}
                  required
                />
              </label>

              <label className="kyc-field">
                <span>Access Token</span>
                <input
                  type="text"
                  placeholder="Paste access token"
                  value={entryToken}
                  onChange={(e) => setEntryToken(e.target.value)}
                  required
                />
              </label>

              <button
                type="submit"
                disabled={!entryMeetingId.trim() || !entryToken.trim()}
                className="btn kyc-btn-indigo btn-lg"
                style={{ width: "100%" }}
              >
                Continue to Verification
              </button>
            </form>

            {errorMessage && (
              <div className="alert alert-error">{errorMessage}</div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 2. Loading session
  if (loading && !session) {
    return (
      <div className="kyc-center-screen">
        <div className="kyc-spinner" />
        <p className="muted" style={{ marginTop: 14 }}>
          Loading your Video KYC verification room...
        </p>
      </div>
    );
  }

  // 3. Invalid / expired session
  if ((errorMessage && !session) || (!loading && !session)) {
    return (
      <div className="kyc-page-bg">
        <div className="kyc-entry-wrap">
          <div className="alert alert-error" style={{ marginBottom: 14 }}>
            {errorMessage || "Unable to load Video KYC session."}
          </div>
          <button
            type="button"
            onClick={() => navigate("/candidate")}
            className="btn"
            style={isMobile ? { width: "100%" } : undefined}
          >
            Enter Another Meeting Link
          </button>
        </div>
      </div>
    );
  }

  // 4. Completed session screen
  if (session.status === "Completed" && !room.connected) {
    return (
      <div className="kyc-page-bg">
        <div className="kyc-entry-wrap">
          <div className="kyc-card kyc-ended-card">
            <CheckCircleIcon size={56} />
            <h2 style={{ margin: "10px 0 6px" }}>
              Video Verification Session Ended
            </h2>
            <p className="muted" style={{ margin: 0 }}>
              Thank you, <strong>{session.candidateName}</strong>. Your
              verification session (<code>{session.meetingId}</code>) has
              concluded. You may now close this window.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // 5. PRE-JOIN SCREEN: Single responsive card with Terms & Conditions + GPS Enable -> Join Meet
  if (!room.connected) {
    return (
      <div className="kyc-page-bg">
        <div className="kyc-prejoin-wrap">
          <div className="kyc-prejoin-card">
            {/* Gradient Top Summary Banner */}
            <div className="kyc-prejoin-banner">
              <div className="kyc-prejoin-banner-top">
                <div className="kyc-banner-title-row">
                  <SecurityIcon size={24} />
                  <h2>Video KYC Check-In ({session.meetingId})</h2>
                </div>
                <span className="kyc-banner-chip">{session.status}</span>
              </div>

              <div className="kyc-banner-meta-grid">
                <div>
                  Candidate: <strong>{session.candidateName}</strong>
                </div>
                <div>
                  Agent: <strong>{session.agentName || "Verification Agent"}</strong>
                </div>
                <div>
                  Meeting ID: <strong>{session.meetingId}</strong>
                </div>
                <div>
                  Consent:{" "}
                  <strong>{consentChecked ? "Accepted" : "Pending"}</strong>
                </div>
              </div>
            </div>

            <div className="kyc-prejoin-body">
              {(errorMessage || room.error) && (
                <div className="alert alert-error" style={{ marginTop: 0, marginBottom: 16 }}>
                  {errorMessage || room.error}
                </div>
              )}
              {room.warning && (
                <div className="alert alert-warn" style={{ marginTop: 0, marginBottom: 16 }}>
                  {room.warning}
                </div>
              )}

              <div className="kyc-prejoin-grid">
                {/* 1. Terms & Privacy Guidelines */}
                <div
                  className={`kyc-check-panel ${
                    consentChecked ? "is-ready" : ""
                  }`}
                >
                  <div>
                    <div className="kyc-check-head">
                      <strong>1. Terms &amp; Privacy Guidelines</strong>
                      {consentChecked && (
                        <span className="pill pill-green">Agreed</span>
                      )}
                    </div>

                    <div className="kyc-dos-label">DO&apos;s:</div>
                    <ul className="kyc-rules-list">
                      <li>Ensure good lighting and keep your face clearly visible.</li>
                      <li>Keep original identity &amp; verification documents ready.</li>
                      <li>Share only the specific document/tab requested by the Agent.</li>
                    </ul>

                    <div className="kyc-donts-label">DON&apos;Ts:</div>
                    <ul className="kyc-rules-list">
                      <li>Do not share banking apps, passwords, PINs, or OTPs.</li>
                      <li>Do not share personal chats, emails, or unrelated windows.</li>
                      <li>Do not allow unauthorized persons to assist or record.</li>
                    </ul>
                  </div>

                  <div className="kyc-consent-footer">
                    <label className="consent-check">
                      <input
                        type="checkbox"
                        checked={consentChecked}
                        onChange={(e) => setConsentChecked(e.target.checked)}
                      />
                      <span>
                        <strong>
                          I accept the Terms &amp; Conditions, Video Recording
                          &amp; Privacy Guidelines.
                        </strong>
                      </span>
                    </label>
                  </div>
                </div>

                {/* 2. Enable GPS Location */}
                <div
                  className={`kyc-check-panel ${gpsCoords ? "is-ready" : ""}`}
                >
                  <div>
                    <div className="kyc-check-head">
                      <strong>2. Enable GPS Location</strong>
                      {gpsCoords && (
                        <span className="pill pill-green">GPS Ready</span>
                      )}
                    </div>

                    <p className="muted" style={{ fontSize: 13, margin: "0 0 14px" }}>
                      Your live latitude, longitude, and address are verified
                      before joining the KYC call.
                    </p>

                    <button
                      type="button"
                      onClick={handleEnableGps}
                      disabled={gpsLoading}
                      className={`btn btn-lg kyc-gps-btn ${
                        gpsCoords ? "kyc-gps-done" : "kyc-btn-indigo"
                      }`}
                    >
                      <GeoIcon size={18} />
                      <span>
                        {gpsLoading
                          ? "Capturing GPS..."
                          : gpsCoords
                          ? "Re-Verify GPS Location"
                          : "Enable & Verify GPS"}
                      </span>
                    </button>

                    {gpsError && (
                      <div className="alert alert-error">{gpsError}</div>
                    )}

                    {gpsCoords && (
                      <div className="gps-coords" style={{ marginTop: 12 }}>
                        Lat: <strong>{gpsCoords.latitude}</strong>, Lng:{" "}
                        <strong>{gpsCoords.longitude}</strong>
                        {gpsCoords.accuracyMeters != null &&
                          ` (±${gpsCoords.accuracyMeters}m)`}
                      </div>
                    )}

                    {gpsCoords?.address && (
                      <div className="gps-address">
                        <strong>Location:</strong> {gpsCoords.address}
                      </div>
                    )}

                    {gpsCoords && mapsReady && (
                      <div ref={mapContainerRef} className="map-preview" />
                    )}
                  </div>

                  <p className="muted" style={{ fontSize: 12, margin: "14px 0 0" }}>
                    Camera and microphone permission will be requested when you
                    click Join Meet.
                  </p>
                </div>
              </div>

              {/* Join Meet CTA */}
              <div className="kyc-join-cta-wrap">
                {!canJoinCall && (
                  <p className="muted" style={{ fontSize: 12, margin: "0 0 8px" }}>
                    Please agree to the Terms &amp; Conditions and enable GPS
                    above to unlock Join Meet.
                  </p>
                )}
                <button
                  type="button"
                  onClick={handleJoinRoom}
                  disabled={!canJoinCall || room.connecting}
                  className="btn btn-lg kyc-join-btn"
                  style={isMobile ? { width: "100%" } : undefined}
                >
                  <JoinCallIcon size={20} />
                  <span>
                    {room.connecting ? "Joining Meeting..." : "Join Meet"}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Hidden file inputs for screenshot/image screen share and PDF/photo upload
  const hiddenImageInput = (
    <>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        onChange={handleImageFileChange}
        style={{ display: "none" }}
      />
      <input
        ref={docUploadInputRef}
        type="file"
        accept="image/*,.pdf"
        onChange={handleDocUploadChange}
        style={{ display: "none" }}
      />
    </>
  );

  // Mobile Share Fallback Modal (when getDisplayMedia is blocked or unavailable)
  const mobileShareDialog = mobileShareOpen && !room.screenShareEnabled && (
    <div
      className="kyc-modal-backdrop"
      onClick={() => setMobileShareOpen(false)}
    >
      <div className="kyc-modal" onClick={(e) => e.stopPropagation()}>
        <div className="kyc-modal-head">
          <strong>Share Screen / Document on Mobile</strong>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setMobileShareOpen(false)}
          >
            ✕
          </button>
        </div>
        <div className="kyc-modal-body">
          <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
            Mobile browsers block OS-level <code>getDisplayMedia</code> screen
            capture. Use any of these options to show your document to the Agent:
          </p>
          <div className="kyc-modal-stack">
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              className="btn btn-lg kyc-btn-indigo"
              style={{ width: "100%" }}
            >
              <UploadImageIcon size={18} />
              <span>Share Screenshot / Photo Live</span>
            </button>

            <div className="kyc-upload-box">
              <label className="kyc-field" style={{ marginBottom: 8 }}>
                <span>Upload Proof (Image or PDF)</span>
                <select
                  value={docCategory}
                  onChange={(e) => setDocCategory(e.target.value)}
                >
                  <option value="IDENTITY_PROOF">Identity Proof</option>
                  <option value="ADDRESS_PROOF">Address Proof</option>
                  <option value="HOUSE_PHOTO">House / Building</option>
                  <option value="SCREENSHOT">DigiLocker / Screenshot</option>
                </select>
              </label>
              <button
                type="button"
                disabled={uploadingDoc}
                onClick={() => docUploadInputRef.current?.click()}
                className="btn"
                style={{ width: "100%" }}
              >
                {uploadingDoc ? "Uploading..." : "Choose File / PDF to Upload"}
              </button>
            </div>

            <button
              type="button"
              onClick={async () => {
                await room.switchCamera("environment");
                setMobileShareOpen(false);
              }}
              disabled={room.switchingCamera}
              className="btn btn-lg"
              style={{ width: "100%" }}
            >
              <FlipCameraIcon size={18} />
              <span>
                {room.switchingCamera
                  ? "Switching Camera..."
                  : "Flip to Back Camera"}
              </span>
            </button>
            <button
              type="button"
              onClick={handleCopyCurrentLink}
              className="btn"
              style={{ width: "100%" }}
            >
              {copiedLink ? "Meeting Link Copied!" : "Copy Link for Desktop"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  // 6A. IN-CALL MOBILE LAYOUT: WhatsApp-style full-screen video with floating PiP & floating controls pill
  if (isMobile) {
    const candidateTile = (compactMode, onClick) => (
      <VideoTile
        variant="overlay"
        compact={compactMode}
        track={room.localVideoTrack}
        isLocal
        mirror={room.cameraFacingMode !== "environment"}
        label="You"
        badge={
          room.cameraFacingMode === "environment" ? "Back Cam" : "Front Cam"
        }
        emptyText="Camera off"
        onClick={onClick}
        className={compactMode ? "kyc-pip-tile" : "kyc-full-tile"}
      />
    );

    const agentTile = (peer, compactMode, onClick) => (
      <VideoTile
        variant="overlay"
        compact={compactMode}
        track={peer?.videoTrack || null}
        label={peer?.name || session.agentName || "Agent"}
        badge={peer ? "AGENT" : undefined}
        emptyText="Waiting for agent..."
        onClick={onClick}
        className={compactMode ? "kyc-pip-tile" : "kyc-full-tile"}
      />
    );

    const screenTile = (compactMode, onClick) => (
      <VideoTile
        variant="overlay"
        compact={compactMode}
        fit="contain"
        track={activeScreenTrack}
        isLocal={Boolean(room.localScreenTrack)}
        mirror={false}
        label={room.localScreenTrack ? "Your Shared Screen" : "Agent Screen"}
        badge="SCREEN"
        emptyText="No screen share"
        onClick={onClick}
        className={compactMode ? "kyc-pip-tile" : "kyc-full-tile"}
      />
    );

    const activeBannerText =
      !dismissedBanner && (room.error || room.warning || errorMessage);

    return (
      <div className="kyc-mobile-stage">
        {hiddenImageInput}

        {/* Top Translucent Header Bar */}
        <div className="kyc-mobile-topbar">
          <div>
            <div className="kyc-mobile-agent-name">
              {session.agentName || "Verification Agent"}
            </div>
            <div className="kyc-mobile-sub">
              {session.meetingId} •{" "}
              {agentPeer ? "Connected" : "Waiting for agent..."}
            </div>
          </div>

          <div className="kyc-mobile-chips">
            <button
              type="button"
              onClick={() => room.switchCamera()}
              disabled={room.switchingCamera}
              className="kyc-chip-btn"
              title="Switch Front / Back Camera"
            >
              <FlipCameraIcon size={14} />
              <span>
                {room.switchingCamera
                  ? "..."
                  : room.cameraFacingMode === "environment"
                  ? "Back"
                  : "Front"}
              </span>
            </button>
            {gpsCoords && (
              <span className="kyc-gps-pill">
                <GeoIcon size={13} />
                <span>GPS OK</span>
              </span>
            )}
          </div>
        </div>

        {/* Full-screen Background Video (swappable on touch swipe or PiP tap) */}
        <div
          className="kyc-mobile-bg-video"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd(() => {
            if (mobileScreenMain) {
              setMobileScreenMain(false);
            } else {
              setSwapMobileVideos((v) => !v);
            }
          })}
        >
          {mobileScreenMain && activeScreenTrack
            ? screenTile(false)
            : swapMobileVideos
            ? agentTile(agentPeer, false)
            : candidateTile(false)}
        </div>

        {/* Floating WhatsApp-style PiP Stack */}
        <div className="kyc-mobile-pip-stack">
          <div
            className="kyc-pip-wrap"
            onClick={() => {
              if (mobileScreenMain) {
                setMobileScreenMain(false);
              } else {
                setSwapMobileVideos((v) => !v);
              }
            }}
          >
            {mobileScreenMain
              ? agentTile(agentPeer, true)
              : swapMobileVideos
              ? candidateTile(true)
              : agentTile(agentPeer, true)}
            <span className="kyc-pip-swap-icon" aria-hidden="true">
              <SwapIcon size={14} />
            </span>
          </div>

          {activeScreenTrack && !mobileScreenMain && (
            <div
              className="kyc-pip-wrap kyc-pip-screen"
              onClick={() => setMobileScreenMain(true)}
            >
              {screenTile(true)}
              <span className="kyc-pip-swap-icon" aria-hidden="true">
                <SwapIcon size={14} />
              </span>
            </div>
          )}

          {extraAgents.map((peer) => (
            <div key={peer.sid} className="kyc-pip-wrap kyc-pip-extra">
              {agentTile(peer, true)}
            </div>
          ))}
        </div>

        {/* Quick Image Share Controls (when sharing a document/screenshot image) */}
        {room.screenShareKind === "image" && (
          <div className="kyc-mobile-doc-bar">
            <button
              type="button"
              onClick={room.rotateSharedImage}
              className="kyc-doc-pill-btn"
            >
              <RotateIcon size={15} />
              <span>Rotate ({room.sharedImageRotation}°)</span>
            </button>
            <button
              type="button"
              onClick={() => imageInputRef.current?.click()}
              className="kyc-doc-pill-btn"
            >
              <UploadImageIcon size={15} />
              <span>Change Image</span>
            </button>
          </div>
        )}

        {/* Floating Alert / Warning Banner */}
        {activeBannerText && (
          <div className="kyc-mobile-alert">
            <div
              className={`alert ${
                room.error || errorMessage ? "alert-error" : "alert-warn"
              } kyc-alert-dismiss`}
            >
              <span>{activeBannerText}</span>
              <button
                type="button"
                onClick={() => {
                  setDismissedBanner(true);
                  room.clearWarning();
                }}
                className="kyc-alert-close"
                aria-label="Dismiss"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* Bottom WhatsApp-style Floating Controls Pill */}
        <div className="kyc-mobile-controls-wrap">
          <div className="kyc-mobile-controls-pill">
            <button
              type="button"
              onClick={room.toggleMic}
              className={`kyc-icon-btn ${
                room.micEnabled ? "" : "is-warn"
              }`}
              aria-label={room.micEnabled ? "Mute Mic" : "Unmute Mic"}
              title={room.micEnabled ? "Mute Mic" : "Unmute Mic"}
            >
              {room.micEnabled ? <MicIcon /> : <MicOffIcon />}
            </button>

            <button
              type="button"
              onClick={room.toggleCamera}
              className={`kyc-icon-btn ${
                room.cameraEnabled ? "" : "is-warn"
              }`}
              aria-label={
                room.cameraEnabled ? "Turn Camera Off" : "Turn Camera On"
              }
              title={room.cameraEnabled ? "Turn Camera Off" : "Turn Camera On"}
            >
              {room.cameraEnabled ? <CamOnIcon /> : <CamOffIcon />}
            </button>

            <button
              type="button"
              onClick={() => room.switchCamera()}
              disabled={room.switchingCamera}
              className={`kyc-icon-btn ${
                room.cameraFacingMode === "environment" ? "is-active" : ""
              }`}
              aria-label="Flip Front / Back Camera"
              title="Flip Front / Back Camera"
            >
              <FlipCameraIcon />
            </button>

            <button
              type="button"
              onClick={handleScreenShareClick}
              className={`kyc-icon-btn ${
                room.screenShareEnabled ? "is-active" : ""
              }`}
              aria-label={
                room.screenShareEnabled ? "Stop Screen Share" : "Share Screen"
              }
              title={
                room.screenShareEnabled
                  ? "Stop Screen Share"
                  : "Share Screen or Document"
              }
            >
              {room.screenShareEnabled ? (
                <StopScreenShareIcon />
              ) : (
                <ScreenShareIcon />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setUnreadCount(0);
                setMobileChatOpen(true);
              }}
              className="kyc-icon-btn kyc-badge-anchor"
              aria-label="Open Chat"
              title="Open Chat"
            >
              <ChatIcon />
              {unreadCount > 0 && (
                <span className="kyc-unread-badge">{unreadCount}</span>
              )}
            </button>

            <button
              type="button"
              onClick={room.leaveRoom}
              className="kyc-icon-btn is-danger"
              aria-label="End Call"
              title="End Call"
            >
              <CallEndIcon />
            </button>
          </div>
        </div>

        {/* Mobile Chat Dialog */}
        {mobileChatOpen && (
          <div
            className="kyc-modal-backdrop"
            onClick={() => setMobileChatOpen(false)}
          >
            <div
              className="kyc-modal kyc-modal-chat"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="kyc-modal-head">
                <strong>Chat with {session.agentName || "Agent"}</strong>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setMobileChatOpen(false)}
                >
                  ✕
                </button>
              </div>
              <div className="kyc-modal-chat-body">
                <ChatPanel
                  messages={room.messages}
                  onSend={room.sendChat}
                  disabled={!room.connected}
                />
              </div>
            </div>
          </div>
        )}

        {mobileShareDialog}
      </div>
    );
  }

  // 6B. IN-CALL DESKTOP / TABLET LAYOUT
  const candidateDesktopTile = (isBig) => (
    <VideoTile
      variant="overlay"
      track={room.localVideoTrack}
      isLocal
      mirror={room.cameraFacingMode !== "environment"}
      label={`${session.candidateName} (You)`}
      badge={room.cameraFacingMode === "environment" ? "BACK CAM" : "FRONT CAM"}
      emptyText="Your camera preview will appear here"
      onClick={!isBig ? () => setCandidatePrimaryDesktop((v) => !v) : undefined}
      className={isBig ? "kyc-desktop-big" : "kyc-desktop-small"}
    />
  );

  const agentDesktopTile = (isBig) =>
    room.remoteParticipants.length === 0 ? (
      <VideoTile
        variant="overlay"
        track={null}
        label={session.agentName || "Verification Agent"}
        emptyText={
          isBig
            ? "Connected to room. Waiting for verification agent to join..."
            : "Waiting for agent..."
        }
        onClick={
          !isBig ? () => setCandidatePrimaryDesktop((v) => !v) : undefined
        }
        className={isBig ? "kyc-desktop-big" : "kyc-desktop-small"}
      />
    ) : (
      <div className="kyc-remote-stack">
        {room.remoteParticipants.map((peer) => (
          <VideoTile
            key={peer.sid}
            variant="overlay"
            track={peer.videoTrack}
            label={peer.name || session.agentName || "Verification Agent"}
            badge={peer.role || "AGENT"}
            emptyText="Agent camera off"
            onClick={
              !isBig ? () => setCandidatePrimaryDesktop((v) => !v) : undefined
            }
            className={
              room.remoteParticipants.length > 1
                ? "kyc-desktop-multi"
                : isBig
                ? "kyc-desktop-big"
                : "kyc-desktop-small"
            }
          />
        ))}
      </div>
    );

  return (
    <div className="kyc-page-bg">
      {hiddenImageInput}
      <div className="kyc-desktop-container">
        {/* Header Banner */}
        <div className="kyc-desktop-header">
          <div>
            <div className="kyc-desktop-title-row">
              <SecurityIcon size={24} className="kyc-indigo-icon" />
              <h2 style={{ margin: 0, fontSize: 19 }}>
                Video KYC Room — {session.meetingId}
              </h2>
              <span className="pill pill-green">In Room</span>
              {gpsCoords && (
                <span className="pill kyc-gps-chip-outline">
                  <GeoIcon size={14} />
                  <span>
                    GPS Verified ({gpsCoords.latitude}, {gpsCoords.longitude})
                  </span>
                </span>
              )}
            </div>
            <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
              Candidate: <strong>{session.candidateName}</strong> | Agent:{" "}
              <strong>{session.agentName || "Verification Agent"}</strong>
            </div>
          </div>

          <button
            type="button"
            onClick={room.leaveRoom}
            className="btn btn-danger"
          >
            Leave Room
          </button>
        </div>

        {(errorMessage || room.error) && (
          <div className="alert alert-error" style={{ marginBottom: 14 }}>
            {errorMessage || room.error}
          </div>
        )}
        {room.warning && (
          <div className="alert alert-warn" style={{ marginBottom: 14 }}>
            {room.warning}
          </div>
        )}

        <div className="kyc-desktop-grid">
          {/* Left: Video Call Area */}
          <div className="kyc-desktop-paper">
            {activeScreenTrack && (
              <div className="kyc-desktop-screen-wrap">
                {agentPeer?.screenTrack && (
                  <VideoTile
                    variant="overlay"
                    fit="contain"
                    track={agentPeer.screenTrack}
                    label={`${agentPeer.name} — Shared Screen`}
                    badge="SCREEN"
                    className="kyc-desktop-screen-tile"
                  />
                )}
                {room.localScreenTrack && (
                  <VideoTile
                    variant="overlay"
                    fit="contain"
                    isLocal
                    mirror={false}
                    track={room.localScreenTrack}
                    label="Your Shared Screen"
                    badge="SHARING"
                    className="kyc-desktop-screen-tile"
                  />
                )}
              </div>
            )}

            <div
              className="kyc-stage-split"
              onTouchStart={handleTouchStart}
              onTouchEnd={handleTouchEnd(() =>
                setCandidatePrimaryDesktop((v) => !v)
              )}
            >
              <div className="kyc-stage-primary">
                {candidatePrimaryDesktop
                  ? candidateDesktopTile(true)
                  : agentDesktopTile(true)}
              </div>
              <div className="kyc-stage-secondary">
                {candidatePrimaryDesktop
                  ? agentDesktopTile(false)
                  : candidateDesktopTile(false)}
              </div>
            </div>

            <div className="kyc-desktop-controls">
              <button
                type="button"
                onClick={room.toggleMic}
                className={`btn kyc-ctrl-btn ${
                  room.micEnabled ? "" : "kyc-btn-warn"
                }`}
              >
                {room.micEnabled ? <MicIcon size={17} /> : <MicOffIcon size={17} />}
                <span>{room.micEnabled ? "Mute" : "Unmute"}</span>
              </button>

              <button
                type="button"
                onClick={room.toggleCamera}
                className={`btn kyc-ctrl-btn ${
                  room.cameraEnabled ? "" : "kyc-btn-warn"
                }`}
              >
                {room.cameraEnabled ? (
                  <CamOnIcon size={17} />
                ) : (
                  <CamOffIcon size={17} />
                )}
                <span>{room.cameraEnabled ? "Camera Off" : "Camera On"}</span>
              </button>

              <button
                type="button"
                onClick={() => room.switchCamera()}
                disabled={room.switchingCamera}
                className="btn kyc-ctrl-btn"
              >
                <FlipCameraIcon size={17} />
                <span>
                  {room.switchingCamera
                    ? "Switching..."
                    : room.cameraFacingMode === "environment"
                    ? "Front Cam"
                    : "Back Cam"}
                </span>
              </button>

              <button
                type="button"
                onClick={handleScreenShareClick}
                className={`btn kyc-ctrl-btn ${
                  room.screenShareEnabled ? "btn-active" : ""
                }`}
              >
                {room.screenShareEnabled ? (
                  <StopScreenShareIcon size={17} />
                ) : (
                  <ScreenShareIcon size={17} />
                )}
                <span>
                  {room.screenShareEnabled
                    ? "Stop Screen Share"
                    : room.canScreenShare
                    ? "Share Screen"
                    : "Share Screen / Doc"}
                </span>
              </button>

              {!room.screenShareEnabled && room.canScreenShare && (
                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  className="btn kyc-ctrl-btn"
                >
                  <UploadImageIcon size={17} />
                  <span>Share Image / Doc</span>
                </button>
              )}

              {room.screenShareKind === "image" && (
                <>
                  <button
                    type="button"
                    onClick={room.rotateSharedImage}
                    className="btn kyc-ctrl-btn"
                  >
                    <RotateIcon size={17} />
                    <span>Rotate ({room.sharedImageRotation}°)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => imageInputRef.current?.click()}
                    className="btn kyc-ctrl-btn"
                  >
                    <span>Change Image</span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setCandidatePrimaryDesktop((v) => !v)}
                className="btn kyc-ctrl-btn"
              >
                <SwapIcon size={17} />
                <span>Swap Screens</span>
              </button>

              <button
                type="button"
                onClick={room.leaveRoom}
                className="btn btn-danger kyc-ctrl-btn"
              >
                <CallEndIcon size={17} />
                <span>End Call</span>
              </button>
            </div>
          </div>

          {/* Right: GPS Info & Chat Sidebar */}
          <div className="kyc-desktop-sidebar">
            {gpsCoords && (
              <div className="kyc-desktop-paper">
                <div className="kyc-sidebar-title">
                  Verification Location &amp; Consent
                </div>
                <div className="gps-coords">
                  Lat: <strong>{gpsCoords.latitude}</strong>, Lng:{" "}
                  <strong>{gpsCoords.longitude}</strong>
                  {gpsCoords.accuracyMeters != null &&
                    ` (±${gpsCoords.accuracyMeters}m)`}
                </div>
                {gpsCoords.address && (
                  <div className="gps-address" style={{ marginTop: 8 }}>
                    {gpsCoords.address}
                  </div>
                )}
                <div className="ok-text" style={{ fontSize: 12, marginTop: 8, fontWeight: 600 }}>
                  ✓ Terms &amp; Conditions Accepted
                </div>
              </div>
            )}

            <ChatPanel
              messages={room.messages}
              onSend={room.sendChat}
              disabled={!room.connected}
            />

            <div className="kyc-desktop-paper">
              <div className="kyc-sidebar-title">
                Upload Document / Screenshot
              </div>
              <div className="kyc-modal-stack">
                <select
                  value={docCategory}
                  onChange={(e) => setDocCategory(e.target.value)}
                  className="kyc-select"
                >
                  <option value="IDENTITY_PROOF">Identity Proof</option>
                  <option value="ADDRESS_PROOF">Address Proof</option>
                  <option value="HOUSE_PHOTO">House / Building</option>
                  <option value="SCREENSHOT">DigiLocker / Screenshot</option>
                </select>
                <button
                  type="button"
                  disabled={uploadingDoc}
                  onClick={() => docUploadInputRef.current?.click()}
                  className="btn"
                >
                  {uploadingDoc ? "Uploading..." : "Choose File / PDF"}
                </button>
                {uploadedDocs.map((d) => (
                  <small key={d.fileName} className="ok-text">
                    Uploaded: {d.fileName}
                  </small>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {mobileShareDialog}
    </div>
  );
}
