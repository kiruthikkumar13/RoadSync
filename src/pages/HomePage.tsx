import React, { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Camera, Upload, ArrowRight, Play, LogOut, UserCheck } from 'lucide-react';
import { useAuth } from '../lib/auth';

export function HomePage() {
  const navigate = useNavigate();
  const { user, openLoginModal, logout } = useAuth();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const launchVideoFile = (file: File | undefined) => {
    if (!file) return;
    navigate('/scan?mode=video', { state: { videoFile: file } });
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file && file.type.startsWith('video/')) {
      launchVideoFile(file);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Slim Top Navigation */}
      <header className="w-full border-b border-slate-200/80 bg-white/90 backdrop-blur-xs">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
          <Link to="/" className="font-display text-lg font-bold tracking-tight text-slate-950 whitespace-nowrap">
            MotoSurvey <span className="text-teal-700">DRDA</span>
          </Link>

          <nav className="flex items-center gap-4 sm:gap-6 text-sm">
            <Link
              to="/overview"
              className="text-slate-600 hover:text-slate-950 font-medium transition-colors whitespace-nowrap"
            >
              Dashboard
            </Link>
            {user ? (
              <button
                type="button"
                onClick={logout}
                className="inline-flex items-center gap-1.5 text-slate-600 hover:text-slate-950 font-medium transition-colors whitespace-nowrap"
              >
                <LogOut className="h-4 w-4" />
                <span className="hidden sm:inline">{user.full_name}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={openLoginModal}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                <UserCheck className="h-3.5 w-3.5" />
                Sign In
              </button>
            )}
          </nav>
        </div>
      </header>

      {/* Focused, Simple Start Screen */}
      <main className="flex-1 flex flex-col items-center justify-center px-5 sm:px-8 py-12 sm:py-16">
        <div className="w-full max-w-4xl">
          <div className="text-center max-w-xl mx-auto">
            <p className="text-xs font-semibold tracking-wider uppercase text-teal-700">
              DRDA Kanniyakumari
            </p>
            <h1 className="mt-3 text-4xl sm:text-5xl font-bold tracking-tight text-slate-950 leading-[1.08]">
              Detect road defects in seconds.
            </h1>
            <p className="mt-4 text-base text-slate-600 leading-relaxed">
              Check if a view is a road, identify its surface type, measure width and length, and catch potholes or cracks with live audio alerts.
            </p>
          </div>

          {/* Primary 2-Option Action Stage */}
          <div className="mt-10 grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Option 1: Live Camera */}
            <button
              type="button"
              onClick={() => navigate('/scan?mode=camera')}
              className="group relative flex min-h-[290px] flex-col justify-between overflow-hidden rounded-2xl bg-slate-950 p-8 text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2"
            >
              <img
                src="/src/assets/images/survey_good_corridor_1798187508397.jpg"
                alt=""
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-30 transition-transform duration-500 group-hover:scale-105"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/80 to-slate-900/55"
              />

              <div className="relative flex h-12 w-12 items-center justify-center rounded-xl bg-teal-600 text-white shadow-sm">
                <Camera className="h-6 w-6" />
              </div>

              <div className="relative mt-10">
                <h2 className="text-2xl font-bold tracking-tight text-white">
                  Use Live Camera
                </h2>
                <p className="mt-2 text-sm text-slate-300 leading-relaxed max-w-xs">
                  Point your camera at the road for real-time detection with beep alerts as you ride.
                </p>
                <div className="mt-6 inline-flex items-center gap-2 rounded-lg bg-teal-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors group-hover:bg-teal-500">
                  Start Live Camera
                  <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                </div>
              </div>
            </button>

            {/* Option 2: Upload Video */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              role="button"
              tabIndex={0}
              className={`group flex min-h-[290px] cursor-pointer flex-col justify-between rounded-2xl border p-8 text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2 ${
                dragActive
                  ? 'border-teal-600 bg-teal-50/70'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="video/mp4,video/webm,video/quicktime"
                onChange={(e) => launchVideoFile(e.target.files?.[0])}
                className="sr-only"
              />

              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-900 transition-colors group-hover:bg-slate-900 group-hover:text-white">
                <Upload className="h-6 w-6" />
              </div>

              <div className="mt-10">
                <h2 className="text-2xl font-bold tracking-tight text-slate-950">
                  Upload Road Video
                </h2>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed max-w-xs">
                  {dragActive
                    ? 'Drop your road video here to start scanning right away.'
                    : 'Choose or drop an MP4, WebM, or MOV video to scan every frame and build a report.'}
                </p>
                <div className="mt-6 inline-flex items-center gap-2 rounded-lg bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white transition-colors group-hover:bg-slate-800">
                  Choose Video File
                  <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                </div>
              </div>
            </div>
          </div>

          {/* Quiet Secondary Links */}
          <div className="mt-8 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm text-slate-600">
            <button
              type="button"
              onClick={() => navigate('/scan?mode=demo')}
              className="inline-flex items-center gap-1.5 font-medium text-teal-700 hover:text-teal-800 transition-colors whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" />
              Try sample road video
            </button>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <Link to="/overview" className="hover:text-slate-950 transition-colors whitespace-nowrap">
              Survey dashboard
            </Link>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <Link to="/map" className="hover:text-slate-950 transition-colors whitespace-nowrap">
              Corridor map
            </Link>
          </div>
        </div>
      </main>

      {/* Minimal Footer Summary */}
      <footer className="py-5 px-5 sm:px-8 text-center text-xs text-slate-500">
        Highway, tar, mud &amp; off-road classification · Road width &amp; length estimate · Instant audio alerts &amp; PDF/CSV report
      </footer>
    </div>
  );
}
