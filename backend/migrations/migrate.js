const crypto = require("crypto");
const path = require("path");
const mongoose = require("mongoose");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const LivekitKyc = require("../models/livekit_kyc.model");
const { connectMongo } = require("../utils/db");

async function runMigration({ fresh = false } = {}) {
  const mongoUrl = process.env.MONGO_URL;
  await connectMongo(mongoUrl);
  console.log("[migrate] Connected to MongoDB:", mongoose.connection.name);

  try {
    await LivekitKyc.createCollection();
  } catch (err) {
    if (err.codeName !== "NamespaceExists" && err.code !== 48) {
      console.warn("[migrate] createCollection warning:", err.message);
    }
  }

  if (fresh) {
    console.log("[migrate] --fresh flag detected: clearing livekit-kyc collection...");
    await LivekitKyc.deleteMany({});
  }

  await LivekitKyc.syncIndexes();

  const demoMeetings = [
    {
      meetingId: "LK-DEMO0001",
      candidateJoinToken: crypto.randomBytes(16).toString("hex"),
      agentName: "Demo BGV Agent",
      candidateName: "Demo Candidate 1",
      status: "Scheduled",
    },
    {
      meetingId: "LK-DEMO0002",
      candidateJoinToken: crypto.randomBytes(16).toString("hex"),
      agentName: "Priya Nair",
      candidateName: "Aarav Sharma",
      status: "Scheduled",
    },
  ];

  const frontendBase = (
    process.env.FRONTEND_BASE_URL || "http://localhost:5173"
  ).replace(/\/$/, "");

  for (const item of demoMeetings) {
    let doc = await LivekitKyc.findOne({ meetingId: item.meetingId });
    if (!doc) {
      doc = await LivekitKyc.create(item);
      console.log(
        `[migrate] Seeded ${doc.meetingId} | Candidate Link: ${frontendBase}/candidate/${doc.meetingId}?token=${doc.candidateJoinToken}`
      );
    } else {
      console.log(`[migrate] Already exists: ${doc.meetingId}`);
    }
  }

  const totalCount = await LivekitKyc.countDocuments();
  const indexes = await LivekitKyc.collection.indexes();
  console.log(
    `[migrate] Complete. Collection="${LivekitKyc.collection.name}", Documents=${totalCount}, Indexes=${indexes
      .map((i) => i.name)
      .join(", ")}`
  );
}

if (require.main === module) {
  const fresh = process.argv.includes("--fresh");
  runMigration({ fresh })
    .then(async () => {
      await mongoose.disconnect();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error("[migrate] Migration failed:", err.message);
      try {
        await mongoose.disconnect();
      } catch {
        // ignore
      }
      process.exit(1);
    });
}

module.exports = { runMigration };
