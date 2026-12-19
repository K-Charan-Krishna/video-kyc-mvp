const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");
const multer = require("multer");
const ffmpeg = require("fluent-ffmpeg");
const { AccessToken, RoomServiceClient } = require("livekit-server-sdk");
const LivekitKyc = require("../models/livekit_kyc.model");

try {
  const ffmpegStatic = require("ffmpeg-static");
  if (ffmpegStatic) {
    ffmpeg.setFfmpegPath(ffmpegStatic);
  }
} catch {
  // Fallback to system ffmpeg if ffmpeg-static is unavailable
}

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
});

function getStorageRoot() {
  const configured = (process.env.STORAGE_DIR || "./kyc-storage").trim();
  return path.isAbsolute(configured)
    ? path.resolve(configured)
    : path.resolve(__dirname, "..", configured);
}

function getMeetingStorageDir(meetingId) {
  const safeId = String(meetingId || "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeId) {
    throw new Error("Invalid meetingId");
  }
  const dir = path.join(getStorageRoot(), safeId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function convertToMp4(inputPath, outputPath) {
  const runFfmpeg = (options) =>
    new Promise((resolve, reject) => {
      ffmpeg(inputPath)
        .outputOptions(options)
        .output(outputPath)
        .on("end", resolve)
        .on("error", reject)
        .run();
    });

  return runFfmpeg([
    "-c:v libx264",
    "-preset fast",
    "-pix_fmt yuv420p",
    "-c:a aac",
    "-movflags +faststart",
  ]).catch(() =>
    // Retry without audio stream if recorded stream had no audio track
    runFfmpeg([
      "-c:v libx264",
      "-preset fast",
      "-pix_fmt yuv420p",
      "-an",
      "-movflags +faststart",
    ])
  );
}

function getGoogleMapsApiKey() {
  const key = (process.env.GOOGLE_MAPS_API_KEY || "").trim();
  if (!key || key.includes("your_google_maps")) return "";
  return key;
}

async function reverseGeocodeCoords(lat, lng) {
  const apiKey = getGoogleMapsApiKey();
  if (!apiKey || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }
  try {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${encodeURIComponent(
      `${lat},${lng}`
    )}&key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(url);
    const json = await response.json();
    return json?.results?.[0]?.formatted_address || null;
  } catch {
    return null;
  }
}

function getClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  let raw =
    (typeof forwarded === "string" && forwarded.split(",")[0].trim()) ||
    req.headers["x-real-ip"] ||
    req.ip ||
    req.socket?.remoteAddress ||
    "";

  if (raw.startsWith("::ffff:")) {
    raw = raw.slice(7);
  }
  if (raw === "::1") {
    raw = "127.0.0.1";
  }
  return raw || null;
}

function getLiveKitConfig() {
  const url = (process.env.LIVEKIT_URL || "").trim();
  const apiKey = (process.env.LIVEKIT_API_KEY || "").trim();
  const apiSecret = (process.env.LIVEKIT_API_SECRET || "").trim();

  if (
    !url ||
    !apiKey ||
    !apiSecret ||
    url.includes("your-project") ||
    apiKey.includes("your_livekit") ||
    apiSecret.includes("your_livekit")
  ) {
    throw new Error(
      "LiveKit credentials are not configured. Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET in backend/.env."
    );
  }
  return { url, apiKey, apiSecret };
}

function toHttpUrl(wsUrl) {
  if (wsUrl.startsWith("wss://")) return `https://${wsUrl.slice(6)}`;
  if (wsUrl.startsWith("ws://")) return `http://${wsUrl.slice(5)}`;
  return wsUrl;
}

async function mintRoomToken({ roomName, identity, name, role, isAdmin = false }) {
  const { url, apiKey, apiSecret } = getLiveKitConfig();
  const at = new AccessToken(apiKey, apiSecret, {
    identity,
    name,
    metadata: JSON.stringify({ role, name }),
    ttl: "2h",
  });

  at.addGrant({
    roomJoin: true,
    room: roomName,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    roomAdmin: isAdmin,
  });

  const livekitToken = await at.toJwt();
  return { livekitUrl: url, livekitToken };
}

router.get("/health", (_req, res) => {
  res.json({
    ok: true,
    service: "video-kyc-livekit",
    storageRoot: getStorageRoot(),
  });
});

// List all meetings from livekit-kyc collection
router.get("/meetings", async (_req, res) => {
  try {
    const meetings = await LivekitKyc.find({}).sort({ createdAt: -1 }).lean();
    res.json({ ok: true, data: meetings });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Create a new KYC meeting in livekit-kyc collection
router.post("/meetings", async (req, res) => {
  try {
    const agentName = String(req.body.agentName || "").trim();
    const candidateName = String(req.body.candidateName || "").trim();

    if (!agentName || !candidateName) {
      return res.status(400).json({
        ok: false,
        error: "agentName and candidateName are required",
      });
    }

    const meetingId = `LK-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const candidateJoinToken = crypto.randomBytes(16).toString("hex");
    const agentIp = getClientIp(req);

    const meeting = await LivekitKyc.create({
      meetingId,
      candidateJoinToken,
      agentName,
      candidateName,
      agentIp,
      status: "Scheduled",
    });

    const frontendBase = (
      req.headers.origin ||
      process.env.FRONTEND_BASE_URL ||
      "http://localhost:5173"
    ).replace(/\/$/, "");

    res.status(201).json({
      ok: true,
      data: {
        ...meeting.toObject(),
        candidateJoinUrl: `${frontendBase}/candidate/${meetingId}?token=${candidateJoinToken}`,
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Agent requests LiveKit token & updates agentIp
router.post("/meetings/:meetingId/agent-token", async (req, res) => {
  try {
    const { meetingId } = req.params;
    const meeting = await LivekitKyc.findOne({ meetingId });
    if (!meeting) {
      return res.status(404).json({ ok: false, error: "Meeting not found" });
    }
    if (meeting.status === "Completed") {
      return res.status(410).json({ ok: false, error: "Meeting is already Completed" });
    }

    meeting.agentIp = getClientIp(req);
    meeting.agentJoinedAt = new Date();
    if (meeting.status === "Scheduled") {
      meeting.status = "In Progress";
    }
    await meeting.save();

    const { livekitUrl, livekitToken } = await mintRoomToken({
      roomName: meeting.meetingId,
      identity: `agent-${meeting.meetingId}`,
      name: meeting.agentName,
      role: "AGENT",
      isAdmin: true,
    });

    res.json({
      ok: true,
      data: {
        roomId: meeting.meetingId,
        livekitUrl,
        livekitToken,
        meeting,
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Candidate validates link credentials (returns meetingId/roomId & participant names)
router.get("/meetings/:meetingId/candidate-session", async (req, res) => {
  try {
    const { meetingId } = req.params;
    const token = String(req.query.token || req.headers["x-candidate-token"] || "").trim();

    if (!token) {
      return res.status(401).json({ ok: false, error: "Candidate token is required" });
    }

    const meeting = await LivekitKyc.findOne({
      meetingId,
      candidateJoinToken: token,
    }).lean();

    if (!meeting) {
      return res.status(404).json({ ok: false, error: "Invalid meeting link or token" });
    }
    if (meeting.status === "Completed") {
      return res.status(410).json({ ok: false, error: "Meeting is already Completed" });
    }

    res.json({
      ok: true,
      data: {
        meetingId: meeting.meetingId,
        candidateName: meeting.candidateName,
        agentName: meeting.agentName,
        status: meeting.status,
        privacyConsentAccepted: Boolean(meeting.privacyConsentAccepted),
        candidateGps: meeting.candidateGps || null,
        googleMapsApiKey: getGoogleMapsApiKey() || null,
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Candidate exchanges credentials for LiveKit token & saves candidateIp
router.post("/meetings/:meetingId/candidate-token", async (req, res) => {
  try {
    const { meetingId } = req.params;
    const token = String(
      req.body.token || req.query.token || req.headers["x-candidate-token"] || ""
    ).trim();

    if (!token) {
      return res.status(401).json({ ok: false, error: "Candidate token is required" });
    }

    const meeting = await LivekitKyc.findOne({
      meetingId,
      candidateJoinToken: token,
    });

    if (!meeting) {
      return res.status(404).json({ ok: false, error: "Invalid meeting credentials" });
    }
    if (meeting.status === "Completed") {
      return res.status(410).json({ ok: false, error: "Meeting is already Completed" });
    }

    const consentAccepted =
      req.body.consentAccepted === true ||
      req.body.consentAccepted === "true" ||
      Boolean(meeting.privacyConsentAccepted);

    if (!consentAccepted) {
      return res.status(400).json({
        ok: false,
        error: "Please accept Terms & Conditions before joining",
      });
    }

    const lat =
      req.body.latitude !== undefined && req.body.latitude !== null
        ? Number(req.body.latitude)
        : meeting.candidateGps?.latitude;
    const lng =
      req.body.longitude !== undefined && req.body.longitude !== null
        ? Number(req.body.longitude)
        : meeting.candidateGps?.longitude;
    const acc =
      req.body.accuracyMeters !== undefined && req.body.accuracyMeters !== null
        ? Number(req.body.accuracyMeters)
        : meeting.candidateGps?.accuracyMeters ?? null;

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({
        ok: false,
        error: "Please enable GPS location before joining the call",
      });
    }

    let resolvedAddress =
      typeof req.body.address === "string" && req.body.address.trim()
        ? req.body.address.trim()
        : meeting.candidateGps?.address || null;
    if (!resolvedAddress) {
      resolvedAddress = await reverseGeocodeCoords(lat, lng);
    }

    if (!meeting.privacyConsentAccepted) {
      meeting.privacyConsentAccepted = true;
      meeting.privacyConsentAcceptedAt = new Date();
    }
    meeting.candidateGps = {
      latitude: lat,
      longitude: lng,
      accuracyMeters: Number.isFinite(acc) ? acc : null,
      address: resolvedAddress,
      capturedAt: new Date(),
    };
    meeting.candidateIp = getClientIp(req);
    meeting.candidateJoinedAt = new Date();
    if (meeting.status === "Scheduled") {
      meeting.status = "In Progress";
    }
    await meeting.save();

    const { livekitUrl, livekitToken } = await mintRoomToken({
      roomName: meeting.meetingId,
      identity: `candidate-${meeting.meetingId}`,
      name: meeting.candidateName,
      role: "CANDIDATE",
      isAdmin: false,
    });

    res.json({
      ok: true,
      data: {
        roomId: meeting.meetingId,
        livekitUrl,
        livekitToken,
        meeting: {
          meetingId: meeting.meetingId,
          candidateName: meeting.candidateName,
          agentName: meeting.agentName,
          candidateIp: meeting.candidateIp,
          privacyConsentAccepted: meeting.privacyConsentAccepted,
          candidateGps: meeting.candidateGps,
          status: meeting.status,
        },
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Agent uploads recording chunk during call
router.post(
  "/meetings/:meetingId/recording-chunk",
  upload.single("chunk"),
  async (req, res) => {
    try {
      const { meetingId } = req.params;
      const chunkIndex = Number(req.body.chunkIndex ?? 0);
      if (!req.file) {
        return res.status(400).json({ ok: false, error: "Recording chunk is required" });
      }

      const meeting = await LivekitKyc.findOne({ meetingId }).lean();
      if (!meeting) {
        return res.status(404).json({ ok: false, error: "Meeting not found" });
      }

      const meetingDir = getMeetingStorageDir(meeting.meetingId);
      const stagingDir = path.join(meetingDir, ".staging");
      if (!fs.existsSync(stagingDir)) {
        fs.mkdirSync(stagingDir, { recursive: true });
      }

      const partPath = path.join(
        stagingDir,
        `${String(chunkIndex).padStart(6, "0")}.part`
      );
      fs.writeFileSync(partPath, req.file.buffer);

      res.json({ ok: true, data: { chunkIndex, saved: true } });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

// Agent finalizes recording -> converts/stores as MP4 in STORAGE_DIR/<meetingId>/
router.post(
  "/meetings/:meetingId/recording-finalize",
  upload.single("file"),
  async (req, res) => {
    try {
      const { meetingId } = req.params;
      const durationSec = Number(req.body.durationSec || 0) || null;
      const mimeType = String(req.body.mimeType || req.file?.mimetype || "").toLowerCase();

      const meeting = await LivekitKyc.findOne({ meetingId });
      if (!meeting) {
        return res.status(404).json({ ok: false, error: "Meeting not found" });
      }

      const meetingDir = getMeetingStorageDir(meeting.meetingId);
      const stagingDir = path.join(meetingDir, ".staging");
      const rawExt = mimeType.includes("mp4") ? ".mp4" : ".webm";
      const rawPath = path.join(meetingDir, `${meeting.meetingId}_raw_${Date.now()}${rawExt}`);

      if (req.file) {
        fs.writeFileSync(rawPath, req.file.buffer);
      } else if (fs.existsSync(stagingDir)) {
        const parts = fs.readdirSync(stagingDir).sort();
        if (!parts.length) {
          return res.status(400).json({ ok: false, error: "No recording chunks found" });
        }
        const writeStream = fs.createWriteStream(rawPath);
        for (const part of parts) {
          writeStream.write(fs.readFileSync(path.join(stagingDir, part)));
        }
        await new Promise((resolve, reject) => {
          writeStream.on("finish", resolve);
          writeStream.on("error", reject);
          writeStream.end();
        });
      } else {
        return res.status(400).json({ ok: false, error: "No recording data found" });
      }

      const mp4FileName = `${meeting.meetingId}_${Date.now()}.mp4`;
      const mp4Path = path.join(meetingDir, mp4FileName);

      if (rawExt === ".mp4") {
        fs.renameSync(rawPath, mp4Path);
      } else {
        await convertToMp4(rawPath, mp4Path);
        if (fs.existsSync(rawPath)) {
          fs.unlinkSync(rawPath);
        }
      }

      if (fs.existsSync(stagingDir)) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      }

      const stats = fs.statSync(mp4Path);
      meeting.recordingFileName = mp4FileName;
      meeting.recordingPath = mp4Path;
      meeting.recordingSizeBytes = stats.size;
      meeting.recordingDurationSec = durationSec;
      meeting.recordedAt = new Date();
      await meeting.save();

      res.json({
        ok: true,
        data: {
          recordingFileName: mp4FileName,
          recordingPath: mp4Path,
          recordingSizeBytes: stats.size,
          recordingDurationSec: durationSec,
        },
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

// Agent captures Candidate snapshot evidence -> stores in same STORAGE_DIR/<meetingId>/ folder
router.post(
  "/meetings/:meetingId/snapshot",
  upload.single("snapshot"),
  async (req, res) => {
    try {
      const { meetingId } = req.params;
      if (!req.file) {
        return res.status(400).json({ ok: false, error: "Snapshot image is required" });
      }

      const meeting = await LivekitKyc.findOne({ meetingId });
      if (!meeting) {
        return res.status(404).json({ ok: false, error: "Meeting not found" });
      }

      const rawCategory = String(req.body.category || "CANDIDATE_PHOTO")
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_]/g, "_");
      const category = rawCategory || "CANDIDATE_PHOTO";
      const watermarkText = String(req.body.watermarkText || "").trim();

      const meetingDir = getMeetingStorageDir(meeting.meetingId);
      const fileName = `snapshot_${category}_${meeting.meetingId}_${Date.now()}.jpg`;
      const filePath = path.join(meetingDir, fileName);
      fs.writeFileSync(filePath, req.file.buffer);

      const snapshotEntry = {
        fileName,
        filePath,
        category,
        watermarkText,
        capturedAt: new Date(),
      };
      meeting.snapshots.push(snapshotEntry);
      await meeting.save();

      res.status(201).json({ ok: true, data: snapshotEntry });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

// Candidate uploads ID/Address proof or screenshot during call -> stored in STORAGE_DIR/<meetingId>/
router.post(
  "/meetings/:meetingId/candidate-upload",
  upload.single("file"),
  async (req, res) => {
    try {
      const { meetingId } = req.params;
      const token = String(
        req.body.token || req.query.token || req.headers["x-candidate-token"] || ""
      ).trim();

      if (!token) {
        return res.status(401).json({ ok: false, error: "Candidate token is required" });
      }
      if (!req.file) {
        return res.status(400).json({ ok: false, error: "Document file is required" });
      }

      const meeting = await LivekitKyc.findOne({
        meetingId,
        candidateJoinToken: token,
      });
      if (!meeting) {
        return res.status(404).json({ ok: false, error: "Invalid meeting credentials" });
      }

      const category =
        String(req.body.category || "IDENTITY_PROOF")
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9_]/g, "_") || "IDENTITY_PROOF";
      const origExt = path.extname(req.file.originalname || "").toLowerCase();
      const safeExt = [".jpg", ".jpeg", ".png", ".webp", ".pdf"].includes(origExt)
        ? origExt
        : ".jpg";

      const meetingDir = getMeetingStorageDir(meeting.meetingId);
      const fileName = `doc_${category}_${meeting.meetingId}_${Date.now()}${safeExt}`;
      const filePath = path.join(meetingDir, fileName);
      fs.writeFileSync(filePath, req.file.buffer);

      const docEntry = {
        fileName,
        filePath,
        category,
        uploadedAt: new Date(),
      };
      meeting.candidateDocs.push(docEntry);
      await meeting.save();

      res.status(201).json({ ok: true, data: docEntry });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

// Stream or download stored MP4 recording / JPG snapshot from STORAGE_DIR/<meetingId>/
router.get("/meetings/:meetingId/files/:fileName", async (req, res) => {
  try {
    const { meetingId, fileName } = req.params;
    const safeName = path.basename(fileName);
    const meetingDir = getMeetingStorageDir(meetingId);
    const filePath = path.join(meetingDir, safeName);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ ok: false, error: "File not found" });
    }

    const ext = path.extname(safeName).toLowerCase();
    if (ext === ".mp4") {
      const stat = fs.statSync(filePath);
      const range = req.headers.range;
      if (range) {
        const [startStr, endStr] = range.replace(/bytes=/, "").split("-");
        const start = parseInt(startStr, 10);
        const end = endStr ? parseInt(endStr, 10) : stat.size - 1;
        res.writeHead(206, {
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
          "Content-Type": "video/mp4",
        });
        return fs.createReadStream(filePath, { start, end }).pipe(res);
      }
      res.writeHead(200, {
        "Content-Length": stat.size,
        "Content-Type": "video/mp4",
      });
      return fs.createReadStream(filePath).pipe(res);
    }

    return res.sendFile(filePath);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// Mark meeting Completed and close LiveKit room if active
router.patch("/meetings/:meetingId/complete", async (req, res) => {
  try {
    const { meetingId } = req.params;
    const meeting = await LivekitKyc.findOne({ meetingId });
    if (!meeting) {
      return res.status(404).json({ ok: false, error: "Meeting not found" });
    }

    meeting.status = "Completed";
    await meeting.save();

    try {
      const { url, apiKey, apiSecret } = getLiveKitConfig();
      const roomService = new RoomServiceClient(toHttpUrl(url), apiKey, apiSecret);
      await roomService.deleteRoom(meeting.meetingId);
    } catch {
      // Room may already be empty/closed or LiveKit creds not set yet
    }

    res.json({ ok: true, data: meeting });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;
