import React, { useEffect, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Map as MapIcon,
  TableProperties,
  AlertOctagon,
  Signpost,
  Download,
  Video,
  Menu,
  X,
  LogOut,
  UserCheck,
  Wifi,
  WifiOff,
  RefreshCw,
  Camera,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { roleLabel } from '../lib/format';
import { flushTelemetryQueue, getQueuedChunks } from '../lib/offlineQueue';

const NAV_ITEMS = [
  { to: '/', label: 'Start Scan', icon: Camera },
  { to: '/overview', label: 'Overview', icon: LayoutDashboard },
  { to: '/surveys/new', label: 'Corridor Studio', icon: Video },
  { to: '/map', label: 'Corridor Map', icon: MapIcon },
  { to: '/inventory', label: 'Road Inventory', icon: TableProperties },
  { to: '/defects', label: 'Defects Ledger', icon: AlertOctagon },
  { to: '/assets', label: 'Assets Registry', icon: Signpost },
  { to: '/exports', label: 'GIS Exports', icon: Download },
];

export function Layout({ children }: { children: React.ReactNode }) {
  const { user, token, openLoginModal, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [queuedCount, setQueuedCount] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const refreshQueueCount = async () => {
    try {
      const items = await getQueuedChunks();
      setQueuedCount(items.length);
    } catch {
      setQueuedCount(0);
    }
  };

  useEffect(() => {
    refreshQueueCount();
    const interval = setInterval(refreshQueueCount, 4000);
    const onOnline = async () => {
      setOnline(true);
      if (token) {
        setSyncing(true);
        await flushTelemetryQueue(token);
        await refreshQueueCount();
        setSyncing(false);
      }
    };
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      clearInterval(interval);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [token]);

  const handleManualSync = async () => {
    if (!token) {
      openLoginModal();
      return;
    }
    setSyncing(true);
    try {
      await flushTelemetryQueue(token);
      await refreshQueueCount();
    } finally {
      setSyncing(false);
    }
  };

  const currentNav =
    NAV_ITEMS.find((n) => (n.to === '/' ? location.pathname === '/' : location.pathname.startsWith(n.to))) ??
    NAV_ITEMS[0];

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Desktop Deep Slate Navy Sidebar */}
      <aside className="hidden lg:flex lg:w-60 lg:flex-col lg:fixed lg:inset-y-0 bg-slate-950 text-slate-100 z-30">
        <div className="flex h-16 items-center px-5 border-b border-slate-800/80">
          <NavLink to="/" className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap">
            MotoSurvey DRDA
          </NavLink>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1 overflow-y-auto" aria-label="Main navigation">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-teal-700 text-white'
                    : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                }`
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-slate-800/80 p-4 space-y-3">
          <div className="text-xs text-slate-400 leading-relaxed">
            DRDA Kanniyakumari
            <br />
            Rural Development &amp; PR Dept.
          </div>

          {user ? (
            <div className="space-y-2 border-t border-slate-800/80 pt-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-white truncate">{user.full_name}</p>
                <p className="text-xs text-slate-400 truncate">{roleLabel(user.role)}</p>
              </div>
              <button
                type="button"
                onClick={logout}
                className="flex w-full items-center justify-center gap-2 rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={openLoginModal}
              className="flex w-full items-center justify-center gap-2 rounded-md bg-slate-800 px-3 py-2 text-xs font-medium text-white hover:bg-slate-700 transition-colors"
            >
              <UserCheck className="h-3.5 w-3.5" />
              Staff Sign In
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-950/60" onClick={() => setMobileOpen(false)} />
          <div className="relative z-10 flex w-64 flex-col bg-slate-950 text-slate-100 h-full">
            <div className="flex h-16 items-center justify-between px-5 border-b border-slate-800">
              <span className="font-display text-lg font-bold text-white">MotoSurvey DRDA</span>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                className="p-1.5 text-slate-300 hover:text-white"
                aria-label="Close navigation menu"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1">
              {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={to === '/'}
                  onClick={() => setMobileOpen(false)}
                  className={({ isActive }) =>
                    `flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium ${
                      isActive ? 'bg-teal-700 text-white' : 'text-slate-300 hover:bg-slate-900'
                    }`
                  }
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{label}</span>
                </NavLink>
              ))}
            </nav>
            <div className="border-t border-slate-800 p-4">
              {user ? (
                <button
                  type="button"
                  onClick={() => {
                    logout();
                    setMobileOpen(false);
                  }}
                  className="w-full rounded-md border border-slate-700 px-3 py-2 text-xs font-medium text-slate-200"
                >
                  Sign Out ({user.full_name})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    openLoginModal();
                  }}
                  className="w-full rounded-md bg-teal-700 px-3 py-2 text-xs font-medium text-white"
                >
                  Staff Sign In
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col lg:pl-60 min-w-0">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white/95 px-4 sm:px-6 backdrop-blur-xs">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden rounded-md p-1.5 text-slate-600 hover:bg-slate-100"
              aria-label="Open navigation menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 hidden sm:inline whitespace-nowrap">DRDA Kanniyakumari</span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 truncate">{currentNav.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {(!online || queuedCount > 0) && (
              <button
                type="button"
                onClick={handleManualSync}
                disabled={syncing || !online}
                className="flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 whitespace-nowrap shrink-0"
              >
                {syncing ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : online ? (
                  <Wifi className="h-3.5 w-3.5" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5" />
                )}
                <span>
                  {online ? `Sync Queue (${queuedCount})` : `Offline (${queuedCount} queued)`}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => navigate('/scan')}
              className="rounded-md bg-teal-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 transition-colors whitespace-nowrap shrink-0"
            >
              Start Scan
            </button>
          </div>
        </header>

        <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-6">
          {children}
        </main>
      </div>
    </div>
  );
}
