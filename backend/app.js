const path = require("path");
const express = require("express");
const cors = require("cors");
require("dotenv").config({ path: path.join(__dirname, ".env") });

require("./models/livekit_kyc.model");
const { connectMongo } = require("./utils/db");
const kycRoutes = require("./routes/kyc.routes");

const app = express();
app.set("trust proxy", true);

app.use(
  cors({
    origin: true,
    credentials: true,
  })
);
app.use(express.json());
app.use("/api", kycRoutes);

const mongoUrl = process.env.MONGO_URL || "mongodb://127.0.0.1:27017/video_kyc_livekit";
const port = Number(process.env.PORT || 7300);

connectMongo(mongoUrl)
  .then((conn) => {
    console.log("CONNECTED TO MONGODB:", conn.name);
    app.listen(port, () => {
      console.log(`VIDEO-KYC-LIVEKIT BACKEND RUNNING ON http://localhost:${port}`);
    });
  })
  .catch((err) => {
    console.error("MONGODB CONNECTION ERROR:", err.message);
    process.exit(1);
  });
