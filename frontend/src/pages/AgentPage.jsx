import { useCallback, useEffect, useState } from "react";
import {
  completeMeeting,
  createMeeting,
  extractApiError,
  getAgentLiveKitToken,
  getMeetingFileUrl,
  listMeetings,
  uploadCandidateSnapshot,
} from "../api";
import RoomCallView from "../components/RoomCallView";
import useAgentRecorder from "../useAgentRecorder";
import useLiveKitRoom from "../useLiveKitRoom";

export default function AgentPage() {
  const [agentName, setAgentName] = useState("Demo Agent");
  const [candidateName, setCandidateName] = useState("Demo Candidate");
  const [meetings, setMeetings] = useState([]);
  const [activeMeeting, setActiveMeeting] = useState(null);
  const [creating, setCreating] = useState(false);
  const [capturingSnapshot, setCapturingSnapshot] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const fetchMeetings = useCallback(async () => {
    try {
      const data = await listMeetings();
      setMeetings(data);
    } catch (err) {
      setErrorMessage(extractApiError(err, "Failed to load meetings"));
    }
  }, []);

  const room = useLiveKitRoom({
    onParticipantChange: fetchMeetings,
    onDocumentUploaded: (doc) => {
      setStatusMessage(
        `Candidate uploaded ${doc?.category || "document"}: ${doc?.fileName || ""}`
      );
      fetchMeetings();
    },
  });

  const candidatePeer = room.remoteParticipants[0] || null;

  const recorder = useAgentRecorder({
    meetingId: activeMeeting?.meetingId || "",
    candidateScreenTrack: candidatePeer?.screenTrack || null,
    candidateVideoTrack: candidatePeer?.videoTrack || null,
    candidateAudioTrack: candidatePeer?.audioTrack || null,
    localAudioTrack: room.localAudioTrack,
    onSaved: async (result) => {
      setStatusMessage(
        `MP4 Recording saved: ${result.recordingFileName} (${result.recordingPath})`
      );
      await fetchMeetings();
    },
  });

  useEffect(() => {
    fetchMeetings();
  }, [fetchMeetings]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setErrorMessage("");
    setStatusMessage("");
    setCreating(true);
    try {
      const created = await createMeeting({ agentName, candidateName });
      setStatusMessage(
        `Created meeting ${created.meetingId}. Share the Candidate Link to join.`
      );
      await fetchMeetings();
    } catch (err) {
      setErrorMessage(extractApiError(err, "Could not create meeting"));
    } finally {
      setCreating(false);
    }
  };

  const handleJoinAsAgent = async (meeting) => {
    setErrorMessage("");
    setStatusMessage("");
    try {
      const res = await getAgentLiveKitToken(meeting.meetingId);
      setActiveMeeting(res.meeting);
      await room.joinRoom({
        livekitUrl: res.livekitUrl,
        livekitToken: res.livekitToken,
        roomName: res.roomId,
      });
      await fetchMeetings();
    } catch (err) {
      setErrorMessage(extractApiError(err, "Could not join LiveKit room"));
    }
  };

  const handleCaptureSnapshot = async ({
    blob,
    fileName,
    category,
    watermarkText,
  }) => {
    if (!activeMeeting?.meetingId) return;
    setErrorMessage("");
    setCapturingSnapshot(true);
    try {
      const saved = await uploadCandidateSnapshot(activeMeeting.meetingId, {
        fileBlob: blob,
        fileName,
        category,
        watermarkText,
      });
      setStatusMessage(
        `Snapshot (${saved.category}) saved: ${saved.fileName}`
      );
      await fetchMeetings();
    } catch (err) {
      setErrorMessage(extractApiError(err, "Failed to save snapshot"));
    } finally {
      setCapturingSnapshot(false);
    }
  };

  const handleComplete = async (meetingId) => {
    setErrorMessage("");
    try {
      if (recorder.isRecording && activeMeeting?.meetingId === meetingId) {
        await recorder.stopRecording(true);
      }
      await completeMeeting(meetingId);
      if (room.connected && room.roomId === meetingId) {
        await room.leaveRoom();
        setActiveMeeting(null);
      }
      await fetchMeetings();
    } catch (err) {
      setErrorMessage(extractApiError(err, "Could not complete meeting"));
    }
  };

  const copyCandidateLink = async (meeting) => {
    const link = `${window.location.origin}/candidate/${meeting.meetingId}?token=${meeting.candidateJoinToken}`;
    try {
      await navigator.clipboard.writeText(link);
      setStatusMessage(`Copied Candidate link for ${meeting.meetingId}`);
    } catch {
      setStatusMessage(`Candidate link: ${link}`);
    }
  };

  const liveActiveMeeting =
    meetings.find((m) => m.meetingId === activeMeeting?.meetingId) ||
    activeMeeting;

  return (
    <div className="container">
      <section className="card">
        <h2>Create LiveKit KYC Meeting</h2>
        <form onSubmit={handleCreate} className="inline-form">
          <label>
            Agent Name
            <input
              type="text"
              value={agentName}
              onChange={(e) => setAgentName(e.target.value)}
              required
            />
          </label>
          <label>
            Candidate Name
            <input
              type="text"
              value={candidateName}
              onChange={(e) => setCandidateName(e.target.value)}
              required
            />
          </label>
          <button type="submit" disabled={creating} className="btn btn-primary">
            {creating ? "Creating..." : "Create Meeting"}
          </button>
        </form>
        {statusMessage && <div className="alert alert-info">{statusMessage}</div>}
        {(errorMessage || room.error || recorder.recordError) && (
          <div className="alert alert-error">
            {errorMessage || room.error || recorder.recordError}
          </div>
        )}
        {room.warning && <div className="alert alert-warn">{room.warning}</div>}
      </section>

      {room.connected && activeMeeting && (
        <section className="card">
          <RoomCallView
            room={room}
            selfLabel={`Agent (You): ${activeMeeting.agentName}`}
            peer={candidatePeer}
            peerFallbackLabel={`Candidate: ${activeMeeting.candidateName}`}
            waitingText="Waiting for Candidate to join..."
            connectedPrefix="Candidate Joined"
            onComplete={() => handleComplete(activeMeeting.meetingId)}
            agentTools={{
              recorder,
              capturingSnapshot,
              candidateGps: liveActiveMeeting?.candidateGps || null,
              onCaptureSnapshot: handleCaptureSnapshot,
              onSnapshotError: (msg) => setErrorMessage(msg),
            }}
          />
        </section>
      )}

      <section className="card">
        <div className="section-head">
          <h2>Meetings (Collection: livekit-kyc)</h2>
          <button onClick={fetchMeetings} className="btn">
            Refresh
          </button>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Meeting ID</th>
                <th>Agent Name &amp; IP</th>
                <th>Candidate Name &amp; IP</th>
                <th>Status</th>
                <th>Recording &amp; Snapshots</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {meetings.length === 0 ? (
                <tr>
                  <td colSpan="6" className="muted center">
                    No meetings yet. Create one above.
                  </td>
                </tr>
              ) : (
                meetings.map((m) => (
                  <tr key={m._id}>
                    <td>
                      <code>{m.meetingId}</code>
                    </td>
                    <td>
                      <div>{m.agentName}</div>
                      <small className="muted">IP: {m.agentIp || "—"}</small>
                    </td>
                    <td>
                      <div>{m.candidateName}</div>
                      <small className="muted">
                        IP: {m.candidateIp || "Not joined yet"}
                      </small>
                      {m.candidateGps?.latitude != null && (
                        <div>
                          <small className="muted">
                            GPS: {m.candidateGps.latitude},{" "}
                            {m.candidateGps.longitude}
                          </small>
                          {m.candidateGps.address && (
                            <div>
                              <small className="muted">
                                Loc: {m.candidateGps.address}
                              </small>
                            </div>
                          )}
                        </div>
                      )}
                      {m.privacyConsentAccepted && (
                        <div>
                          <small className="ok-text">T&amp;C Accepted</small>
                        </div>
                      )}
                    </td>
                    <td>
                      <span className="pill">{m.status}</span>
                    </td>
                    <td>
                      <div className="evidence-cell">
                        {m.recordingFileName ? (
                          <a
                            href={getMeetingFileUrl(
                              m.meetingId,
                              m.recordingFileName
                            )}
                            target="_blank"
                            rel="noreferrer"
                            className="file-link"
                          >
                            MP4: {m.recordingFileName}
                          </a>
                        ) : (
                          <small className="muted">No MP4 yet</small>
                        )}
                        {Array.isArray(m.snapshots) && m.snapshots.length > 0 && (
                          <div className="snapshot-links">
                            {m.snapshots.map((snap) => (
                              <a
                                key={snap.fileName}
                                href={getMeetingFileUrl(
                                  m.meetingId,
                                  snap.fileName
                                )}
                                target="_blank"
                                rel="noreferrer"
                                className="file-link"
                              >
                                [{snap.category || "SNAPSHOT"}] {snap.fileName}
                              </a>
                            ))}
                          </div>
                        )}
                        {Array.isArray(m.candidateDocs) &&
                          m.candidateDocs.length > 0 && (
                            <div className="snapshot-links">
                              {m.candidateDocs.map((doc) => (
                                <a
                                  key={doc.fileName}
                                  href={getMeetingFileUrl(
                                    m.meetingId,
                                    doc.fileName
                                  )}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="file-link"
                                >
                                  [DOC: {doc.category}] {doc.fileName}
                                </a>
                              ))}
                            </div>
                          )}
                      </div>
                    </td>
                    <td className="actions">
                      <button
                        onClick={() => copyCandidateLink(m)}
                        className="btn"
                      >
                        Copy Candidate Link
                      </button>
                      <a
                        href={`/candidate/${m.meetingId}?token=${m.candidateJoinToken}`}
                        target="_blank"
                        rel="noreferrer"
                        className="btn"
                      >
                        Open Candidate Tab
                      </a>
                      <button
                        onClick={() => handleJoinAsAgent(m)}
                        disabled={m.status === "Completed" || room.connecting}
                        className="btn btn-primary"
                      >
                        Join as Agent
                      </button>
                      <button
                        onClick={() => handleComplete(m.meetingId)}
                        disabled={m.status === "Completed"}
                        className="btn btn-danger"
                      >
                        Complete
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
