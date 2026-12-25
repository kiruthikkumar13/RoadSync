import React, { useState } from 'react';
import { X, ShieldCheck } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { KANNIYAKUMARI_BLOCKS } from '../lib/format';

export function AuthModal() {
  const { loginModalOpen, closeLoginModal, login, register } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('ae.roads@drda.tn.gov.in');
  const [password, setPassword] = useState('Drda@2026');
  const [fullName, setFullName] = useState('');
  const [blockName, setBlockName] = useState('Agastheeswaram');
  const [role, setRole] = useState<'field_officer' | 'ae_engineer'>('field_officer');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!loginModalOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') {
        await login(email, password);
      } else {
        await register({
          email,
          password,
          full_name: fullName,
          block_name: blockName,
          role,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const fillDemo = (targetEmail: string) => {
    setMode('login');
    setEmail(targetEmail);
    setPassword('Drda@2026');
    setError(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Sign in to MotoSurvey DRDA"
    >
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-teal-700" />
            <h2 className="text-base font-semibold text-slate-900">
              {mode === 'login' ? 'DRDA Staff Sign In' : 'Create Staff Account'}
            </h2>
          </div>
          <button
            type="button"
            onClick={closeLoginModal}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close sign in dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="flex gap-1 rounded-md bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`flex-1 rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                mode === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`flex-1 rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                mode === 'register' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Register
            </button>
          </div>

          {mode === 'register' && (
            <>
              <label className="block">
                <span className="text-xs font-medium text-slate-700">Full Name</span>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. K. Muthuselvam"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-slate-700">Block</span>
                  <select
                    value={blockName}
                    onChange={(e) => setBlockName(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-2 text-sm text-slate-900"
                  >
                    {KANNIYAKUMARI_BLOCKS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-slate-700">Role</span>
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value as 'field_officer' | 'ae_engineer')}
                    className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-2 text-sm text-slate-900"
                  >
                    <option value="field_officer">Field Officer</option>
                    <option value="ae_engineer">Assistant Engineer</option>
                  </select>
                </label>
              </div>
            </>
          )}

          <label className="block">
            <span className="text-xs font-medium text-slate-700">Official Email</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-700">Password</span>
            <input
              type="password"
              required
              minLength={mode === 'register' ? 8 : 4}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </label>

          {error && (
            <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-md bg-teal-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-60 transition-colors"
          >
            {busy ? 'Please wait...' : mode === 'login' ? 'Sign In' : 'Create Account'}
          </button>

          {mode === 'login' && (
            <div className="border-t border-slate-100 pt-3">
              <p className="text-xs text-slate-500 mb-2">
                Seeded demo accounts (password: <span className="font-mono text-slate-700">Drda@2026</span>):
              </p>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => fillDemo('field.kk@drda.tn.gov.in')}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Field Officer
                </button>
                <button
                  type="button"
                  onClick={() => fillDemo('ae.roads@drda.tn.gov.in')}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  AE Engineer
                </button>
                <button
                  type="button"
                  onClick={() => fillDemo('pd.drda@drda.tn.gov.in')}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  DRDA Admin
                </button>
              </div>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
