import axios from "axios";

const API_BASE = (
  import.meta.env.VITE_API_BASE_URL || "http://localhost:7300/api"
).replace(/\/$/, "");

const client = axios.create({
  baseURL: API_BASE,
  timeout: 15000,
});

export function extractApiError(err, fallback = "Request failed") {
  return err?.response?.data?.error || err?.message || fallback;
}

export async function listMeetings() {
  const res = await client.get("/meetings");
  return res.data.data;
}

export async function createMeeting({ agentName, candidateName }) {
  const res = await client.post("/meetings", { agentName, candidateName });
  return res.data.data;
}

export async function getAgentLiveKitToken(meetingId) {
  const res = await client.post(`/meetings/${meetingId}/agent-token`);
  return res.data.data;
}

export async function getCandidateSession(meetingId, token) {
  const res = await client.get(`/meetings/${meetingId}/candidate-session`, {
    params: { token },
  });
  return res.data.data;
}

export async function getCandidateLiveKitToken(
  meetingId,
  { token, consentAccepted, latitude, longitude, accuracyMeters, address }
) {
  const res = await client.post(`/meetings/${meetingId}/candidate-token`, {
    token,
    consentAccepted,
    latitude,
    longitude,
    accuracyMeters,
    address,
  });
  return res.data.data;
}

export async function completeMeeting(meetingId) {
  const res = await client.patch(`/meetings/${meetingId}/complete`);
  return res.data.data;
}

export async function uploadRecordingChunk(meetingId, { chunkBlob, chunkIndex }) {
  const form = new FormData();
  form.append("chunkIndex", String(chunkIndex));
  form.append("chunk", chunkBlob, `chunk_${chunkIndex}.webm`);
  const res = await client.post(`/meetings/${meetingId}/recording-chunk`, form, {
    timeout: 60000,
  });
  return res.data.data;
}

export async function finalizeRecording(meetingId, { durationSec, mimeType }) {
  const res = await client.post(
    `/meetings/${meetingId}/recording-finalize`,
    { durationSec, mimeType },
    { timeout: 120000 }
  );
  return res.data.data;
}

export async function uploadCandidateSnapshot(
  meetingId,
  { fileBlob, fileName, category, watermarkText }
) {
  const form = new FormData();
  form.append("category", category || "CANDIDATE_PHOTO");
  form.append("watermarkText", watermarkText || "");
  form.append("snapshot", fileBlob, fileName || `snapshot_${Date.now()}.jpg`);
  const res = await client.post(`/meetings/${meetingId}/snapshot`, form);
  return res.data.data;
}

export async function uploadCandidateDocument(
  meetingId,
  { token, file, category }
) {
  const form = new FormData();
  form.append("token", token);
  form.append("category", category || "IDENTITY_PROOF");
  form.append("file", file, file.name || `doc_${Date.now()}.jpg`);
  const res = await client.post(`/meetings/${meetingId}/candidate-upload`, form);
  return res.data.data;
}

export function getMeetingFileUrl(meetingId, fileName) {
  return `${API_BASE}/meetings/${encodeURIComponent(
    meetingId
  )}/files/${encodeURIComponent(fileName)}`;
}
