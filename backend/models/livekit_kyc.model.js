const mongoose = require("mongoose");

const SnapshotSchema = new mongoose.Schema(
  {
    fileName: { type: String, required: true },
    filePath: { type: String, required: true },
    category: { type: String, default: "CANDIDATE_PHOTO" },
    watermarkText: { type: String, default: "" },
    capturedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const CandidateDocSchema = new mongoose.Schema(
  {
    fileName: { type: String, required: true },
    filePath: { type: String, required: true },
    category: { type: String, default: "IDENTITY_PROOF" },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const LivekitKycSchema = new mongoose.Schema(
  {
    meetingId: { type: String, required: true, unique: true, index: true },
    candidateJoinToken: { type: String, required: true },
    candidateName: { type: String, required: true, trim: true },
    agentName: { type: String, required: true, trim: true },
    candidateIp: { type: String, default: null },
    agentIp: { type: String, default: null },
    privacyConsentAccepted: { type: Boolean, default: false },
    privacyConsentAcceptedAt: { type: Date, default: null },
    candidateGps: {
      latitude: { type: Number, default: null },
      longitude: { type: Number, default: null },
      accuracyMeters: { type: Number, default: null },
      address: { type: String, default: null },
      capturedAt: { type: Date, default: null },
    },
    status: {
      type: String,
      enum: ["Scheduled", "In Progress", "Completed"],
      default: "Scheduled",
    },
    agentJoinedAt: { type: Date, default: null },
    candidateJoinedAt: { type: Date, default: null },
    recordingFileName: { type: String, default: null },
    recordingPath: { type: String, default: null },
    recordingSizeBytes: { type: Number, default: null },
    recordingDurationSec: { type: Number, default: null },
    recordedAt: { type: Date, default: null },
    snapshots: { type: [SnapshotSchema], default: [] },
    candidateDocs: { type: [CandidateDocSchema], default: [] },
  },
  {
    collection: "livekit-kyc",
    timestamps: true,
    versionKey: false,
  }
);

module.exports = mongoose.model("LivekitKyc", LivekitKycSchema);
