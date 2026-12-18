import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  extractApiError,
  getCandidateLiveKitToken,
  getCandidateSession,
} from "../api";
import RoomCallView from "../components/RoomCallView";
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

export default function CandidatePage() {
  const { meetingId: paramMeetingId } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const meetingId = paramMeetingId || "";
  const token = searchParams.get("token") || "";

  const [manualUrl, setManualUrl] = useState("");
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  // Pre-join checks: Terms & Conditions + GPS Location + Google Maps
  const [consentChecked, setConsentChecked] = useState(false);
  const [gpsCoords, setGpsCoords] = useState(null);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [gpsError, setGpsError] = useState("");
  const [mapsReady, setMapsReady] = useState(Boolean(window.google?.maps));

  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markerInstanceRef = useRef(null);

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
      setErrorMessage(extractApiError(err, "Invalid candidate link"));
    } finally {
      setLoading(false);
    }
  }, [meetingId, token]);

  useEffect(() => {
    loadSession();
  }, [loadSession]);

  // Render Google Map pin and reverse-geocode readable address whenever GPS + Maps are ready
  useEffect(() => {
    if (!mapsReady || !gpsCoords || !mapContainerRef.current || !window.google?.maps) {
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
            prev
              ? { ...prev, address: results[0].formatted_address }
              : prev
          );
        }
      });
    }
  }, [mapsReady, gpsCoords]);

  const handleOpenLink = (e) => {
    e.preventDefault();
    try {
      const parsed = new URL(manualUrl.trim());
      navigate(`${parsed.pathname}${parsed.search}`);
    } catch {
      setErrorMessage("Please paste a valid Candidate Join Link URL.");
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
    if (!canJoinCall) return;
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

  const agentPeer = room.remoteParticipants[0] || null;

  if (!meetingId || !token) {
    return (
      <div className="container">
        <section className="card candidate-hero">
          <h2>Candidate Video KYC Portal</h2>
          <p className="muted">
            Paste the Candidate Join Link shared by your Verification Agent to begin.
          </p>
          <form onSubmit={handleOpenLink} className="inline-form">
            <input
              type="text"
              placeholder="http://localhost:5173/candidate/LK-XXXX?token=..."
              value={manualUrl}
              onChange={(e) => setManualUrl(e.target.value)}
              style={{ flex: 1, minWidth: 280 }}
              required
            />
            <button type="submit" className="btn btn-primary">
              Open Meeting
            </button>
          </form>
          {errorMessage && (
            <div className="alert alert-error">{errorMessage}</div>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="container">
      <section className="card">
        <div className="candidate-header">
          <div>
            <h2 style={{ marginBottom: 4 }}>Candidate Video KYC</h2>
            {session && (
              <div className="muted" style={{ fontSize: 13 }}>
                Meeting: <code>{session.meetingId}</code> | Candidate:{" "}
                <strong>{session.candidateName}</strong> | Agent:{" "}
                <strong>{session.agentName}</strong>
              </div>
            )}
          </div>
          {session && <span className="pill">{session.status}</span>}
        </div>

        {loading && <p className="muted">Validating meeting credentials...</p>}
        {(errorMessage || room.error) && (
          <div className="alert alert-error">{errorMessage || room.error}</div>
        )}
        {room.warning && <div className="alert alert-warn">{room.warning}</div>}

        {session && !room.connected && (
          <div className="kyc-steps">
            <div className="step-card">
              <div className="step-title">
                <span className="step-badge">1</span>
                <strong>Terms &amp; Conditions &amp; Privacy Guidelines</strong>
                <span
                  className={`pill ${
                    consentChecked ? "pill-green" : "pill-yellow"
                  }`}
                >
                  {consentChecked ? "Accepted" : "Required"}
                </span>
              </div>

              <div className="terms-grid">
                <div className="terms-box terms-do">
                  <strong>Please Do</strong>
                  <ul>
                    <li>Ensure good lighting and keep your face clearly visible.</li>
                    <li>Keep original identity &amp; verification documents ready.</li>
                    <li>Share only the specific document/tab requested by the Agent.</li>
                  </ul>
                </div>
                <div className="terms-box terms-dont">
                  <strong>Please Do Not</strong>
                  <ul>
                    <li>Do not share banking apps, passwords, PINs, or OTPs.</li>
                    <li>Do not share personal chats, emails, or unrelated windows.</li>
                    <li>Do not allow unauthorized persons to assist or record.</li>
                  </ul>
                </div>
              </div>

              <label className="consent-check">
                <input
                  type="checkbox"
                  checked={consentChecked}
                  onChange={(e) => setConsentChecked(e.target.checked)}
                />
                <span>
                  I accept the Video KYC Terms &amp; Conditions and consent to live
                  audio/video verification, GPS location capture, and evidence
                  snapshots.
                </span>
              </label>
            </div>

            <div className="step-card">
              <div className="step-title">
                <span className="step-badge">2</span>
                <strong>Enable GPS Location Verification</strong>
                <span
                  className={`pill ${
                    gpsCoords ? "pill-green" : "pill-yellow"
                  }`}
                >
                  {gpsCoords ? "GPS Enabled" : "Required"}
                </span>
              </div>

              <p className="muted" style={{ margin: "6px 0 12px", fontSize: 13 }}>
                Your live latitude, longitude, and Google Maps address are
                captured before joining the KYC call.
              </p>

              <div className="gps-row">
                <button
                  type="button"
                  onClick={handleEnableGps}
                  disabled={gpsLoading}
                  className={`btn ${gpsCoords ? "" : "btn-primary"}`}
                >
                  {gpsLoading
                    ? "Capturing GPS..."
                    : gpsCoords
                    ? "Refresh GPS Location"
                    : "Enable GPS Location"}
                </button>

                {gpsCoords && (
                  <div className="gps-coords">
                    Lat: <strong>{gpsCoords.latitude}</strong>, Lng:{" "}
                    <strong>{gpsCoords.longitude}</strong>
                    {gpsCoords.accuracyMeters != null &&
                      ` (±${gpsCoords.accuracyMeters}m)`}
                  </div>
                )}
              </div>

              {gpsCoords?.address && (
                <div className="gps-address">
                  <strong>Location:</strong> {gpsCoords.address}
                </div>
              )}

              {gpsCoords && mapsReady && (
                <div ref={mapContainerRef} className="map-preview" />
              )}

              {gpsError && <div className="alert alert-error">{gpsError}</div>}
            </div>

            <div className="step-card join-footer">
              <div className="join-checklist">
                <span className={consentChecked ? "ok-text" : "muted"}>
                  {consentChecked ? "✓" : "○"} Terms &amp; Conditions
                </span>
                <span className={gpsCoords ? "ok-text" : "muted"}>
                  {gpsCoords ? "✓" : "○"} GPS Location Enabled
                </span>
              </div>
              <button
                onClick={handleJoinRoom}
                disabled={!canJoinCall || room.connecting}
                className="btn btn-primary btn-lg"
              >
                {room.connecting ? "Joining Room..." : "Join Video KYC Call"}
              </button>
            </div>
          </div>
        )}

        {room.connected && session && (
          <>
            {gpsCoords && (
              <div className="gps-banner">
                GPS Verified: {gpsCoords.latitude}, {gpsCoords.longitude}
                {gpsCoords.address ? ` — ${gpsCoords.address}` : ""} | Consent
                Accepted
              </div>
            )}
            <RoomCallView
              room={room}
              selfLabel={`You: ${session.candidateName}`}
              peer={agentPeer}
              peerFallbackLabel={`Agent: ${session.agentName}`}
              waitingText="Waiting for Agent to join..."
              connectedPrefix="Agent Connected"
            />
          </>
        )}
      </section>
    </div>
  );
}
