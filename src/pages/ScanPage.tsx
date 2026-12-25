import React, { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ArrowLeft, LogOut, UserCheck } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { LiveCameraScanner } from '../components/LiveCameraScanner';
import type { SurveyDetailBundle } from '../shared/types';

interface ScanLocationState {
  videoFile?: File;
}

export function ScanPage() {
  const { user, apiFetch, openLoginModal, logout } = useAuth();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navState = (location.state as ScanLocationState | null) ?? null;

  const modeParam = searchParams.get('mode');
  const initialMode: 'camera' | 'video' | 'demo' | null =
    modeParam === 'camera' || modeParam === 'demo'
      ? modeParam
      : navState?.videoFile
      ? 'video'
      : null;

  const [activeSurvey, setActiveSurvey] = useState<SurveyDetailBundle | null>(null);

  const ensureSurvey = async (): Promise<SurveyDetailBundle | null> => {
    if (activeSurvey) return activeSurvey;
    if (!user) {
      openLoginModal();
      return null;
    }
    const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');
    const created = await apiFetch<SurveyDetailBundle>('/api/surveys', {
      method: 'POST',
      body: JSON.stringify({
        road_code: `KK-LIVE-${stamp}`,
        road_name: `Live Road Scan ${new Date().toLocaleDateString('en-IN')}`,
        block_name: user.block_name || 'Agastheeswaram',
        from_label: 'Scan Start',
        to_label: 'Scan End',
        start_lat: 8.1833,
        start_lng: 77.4119,
        end_lat: 8.1912,
        end_lng: 77.4205,
        camera_height_m: 1.25,
        lane_ref_m: 3.75,
      }),
    });
    setActiveSurvey(created);
    return created;
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-950 transition-colors whitespace-nowrap"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Home
            </Link>
            <span className="text-slate-300" aria-hidden="true">|</span>
            <Link to="/" className="font-display text-sm font-bold tracking-tight text-slate-950 truncate">
              MotoSurvey <span className="text-teal-700">DRDA</span>
            </Link>
          </div>

          <div className="flex items-center gap-3 sm:gap-5 text-xs">
            <Link
              to="/overview"
              className="font-medium text-slate-600 hover:text-slate-950 transition-colors whitespace-nowrap"
            >
              Dashboard
            </Link>
            {user ? (
              <button
                type="button"
                onClick={logout}
                className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-slate-950 whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{user.full_name}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={openLoginModal}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
              >
                <UserCheck className="h-3.5 w-3.5" />
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-6">
        <LiveCameraScanner
          activeSurvey={activeSurvey}
          calibration={{ camera_height_m: 1.25, lane_ref_m: 3.75 }}
          currentCoords={{ lat: 8.1833, lng: 77.4119 }}
          onSurveyUpdated={setActiveSurvey}
          onEnsureSurvey={ensureSurvey}
          initialMode={initialMode}
          initialVideoFile={navState?.videoFile ?? null}
        />
      </main>
    </div>
  );
}
