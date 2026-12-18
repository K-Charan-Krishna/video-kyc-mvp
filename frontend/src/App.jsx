import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import AgentPage from "./pages/AgentPage";
import CandidatePage from "./pages/CandidatePage";

export default function App() {
  return (
    <BrowserRouter>
      <header className="topbar">
        <div className="topbar-inner">
          <span className="brand">Video KYC (LiveKit Minimal)</span>
          <nav className="nav">
            <Link to="/">Agent Portal</Link>
            <Link to="/candidate">Candidate Portal</Link>
          </nav>
        </div>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<AgentPage />} />
          <Route path="/candidate" element={<CandidatePage />} />
          <Route path="/candidate/:meetingId" element={<CandidatePage />} />
        </Routes>
      </main>
    </BrowserRouter>
  );
}
