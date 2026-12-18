# Video KYC MVP (LiveKit)

Minimal Video KYC application using **LiveKit** (`livekit-server-sdk` + `livekit-client`), Express, React (Vite), and MongoDB (`livekit-kyc` collection).

## Features
- **Agent Portal (`/`)**: Create meetings, view `livekit-kyc` records (Agent/Candidate IP, GPS, T&C status), join LiveKit room, view Candidate face & shared screen simultaneously, chat via LiveKit Data Channels, record Candidate stream to `.mp4` locally (`STORAGE_DIR`), and capture watermarked Candidate snapshots (`House / Building`, `Identity Proof`, `Address Proof`, etc.).
- **Candidate Portal (`/candidate/:meetingId?token=...`)**: Pre-join Terms & Conditions acceptance, GPS capture with Google Maps + reverse-geocoded address, live 2-way video/audio, screen sharing, and live chat.

## Folder Structure
- `backend/` — Express API, `livekit-kyc` Mongoose model, LiveKit token minting, MP4 conversion (`ffmpeg-static`), snapshot & file serving, and MongoDB migration.
- `frontend/` — React + Vite UI using `livekit-client`.

## Setup

1. **Backend configuration**:
   Copy `backend/.env.example` to `backend/.env` and set:
   - `MONGO_URL`
   - `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`
   - `STORAGE_DIR` (local folder for `.mp4` recordings and `.jpg` snapshots)
   - `GOOGLE_MAPS_API_KEY` (optional, for Candidate Google Map + reverse geocoding)

2. **Install dependencies & run migration**:
   ```powershell
   cd backend
   npm install
   npm run migrate
   npm start
   ```

3. **Frontend configuration & start**:
   Copy `frontend/.env.example` to `frontend/.env` and run:
   ```powershell
   cd frontend
   npm install
   npm run dev
   ```
