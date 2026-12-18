const dns = require("dns");
const mongoose = require("mongoose");

/**
 * Connects Mongoose to MongoDB. On Windows environments where Node's c-ares
 * defaults to 127.0.0.1 and cannot resolve mongodb+srv SRV records, falls back
 * to public DNS resolvers before connecting.
 */
async function connectMongo(mongoUrl) {
  if (!mongoUrl) {
    throw new Error("MONGO_URL is not configured");
  }

  if (mongoUrl.startsWith("mongodb+srv://")) {
    const servers = dns.getServers();
    if (
      servers.length === 0 ||
      servers.every((s) => s === "127.0.0.1" || s === "::1")
    ) {
      dns.setServers(["8.8.8.8", "1.1.1.1"]);
    }
  }

  await mongoose.connect(mongoUrl);
  return mongoose.connection;
}

module.exports = { connectMongo };
