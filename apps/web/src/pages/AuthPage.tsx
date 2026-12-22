import React, { useState } from 'react';
import { Sparkles, Layers, Users, Zap } from 'lucide-react';
import { api, ApiError, User } from '../lib/api';

interface AuthPageProps {
  onAuthenticated: (token: string, user: User, redirectBoardId?: string) => void;
}

export const AuthPage: React.FC<AuthPageProps> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res =
        mode === 'login'
          ? await api.login(email, password)
          : await api.register(email, name, password);
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const handleQuickDemo = async () => {
    setError(null);
    setLoading(true);
    try {
      try {
        const session = await api.createEvalSession();
        const me = await api.me(session.owner_token);
        onAuthenticated(session.owner_token, me.user, session.board_id);
        return;
      } catch {
        // Fallback if eval hooks are disabled: register/login a demo account
        const demoEmail = `demo-${Date.now().toString(36)}@mirro.app`;
        const reg = await api.register(demoEmail, 'Demo Explorer', 'mirro-demo-123');
        const ws = await api.createWorkspace('Demo Workspace');
        // Store token temporarily for workspace/board calls
        localStorage.setItem('mirro_jwt_token', reg.token);
        const created = await api.createBoard(ws.workspace.id, 'Mirro Sprint Board');
        onAuthenticated(reg.token, reg.user, created.board.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 flex items-center justify-center p-4">
      <div className="max-w-4xl w-full grid md:grid-cols-2 bg-white/95 backdrop-blur rounded-2xl shadow-2xl overflow-hidden border border-white/20">
        {/* Left brand panel */}
        <div className="bg-gradient-to-br from-indigo-600 via-violet-600 to-indigo-800 text-white p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2.5 mb-8">
              <div className="w-9 h-9 rounded-xl bg-white/15 backdrop-blur flex items-center justify-center">
                <Layers className="w-5 h-5 text-white" />
              </div>
              <span className="text-xl font-bold tracking-tight">Mirro</span>
            </div>
            <h1 className="text-3xl font-bold leading-tight mb-4">
              Realtime Collaborative Whiteboard
            </h1>
            <p className="text-indigo-100 text-sm leading-relaxed">
              CRDT-powered infinite canvas with offline merge, live cursors, RBAC sharing, and multi-instance Redis Pub/Sub sync.
            </p>
          </div>

          <div className="space-y-3 mt-8 text-sm text-indigo-100">
            <div className="flex items-center gap-3">
              <Zap className="w-4 h-4 text-amber-300 shrink-0" />
              <span>60fps HTML5 2D canvas with viewport culling</span>
            </div>
            <div className="flex items-center gap-3">
              <Users className="w-4 h-4 text-emerald-300 shrink-0" />
              <span>Conflict-free Yjs sync &amp; live Awareness cursors</span>
            </div>
            <div className="flex items-center gap-3">
              <Sparkles className="w-4 h-4 text-sky-300 shrink-0" />
              <span>IndexedDB offline persistence &amp; auto-merge</span>
            </div>
          </div>
        </div>

        {/* Right auth form */}
        <div className="p-8 flex flex-col justify-center">
          <div className="flex rounded-lg bg-slate-100 p-1 mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`flex-1 py-2 text-sm font-medium rounded-md transition ${
                mode === 'login'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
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
              className={`flex-1 py-2 text-sm font-medium rounded-md transition ${
                mode === 'register'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ada Lovelace"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Password
              </label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 6 characters"
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-semibold rounded-lg text-sm transition cursor-pointer"
            >
              {loading
                ? 'Please wait...'
                : mode === 'login'
                  ? 'Sign In'
                  : 'Create Account'}
            </button>
          </form>

          <div className="relative my-6">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-slate-200" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-white px-2 text-slate-400">Or jump right in</span>
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={handleQuickDemo}
            className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-semibold rounded-lg text-sm transition flex items-center justify-center gap-2 cursor-pointer"
          >
            <Sparkles className="w-4 h-4 text-amber-300" />
            Quick Demo Login &amp; Open Board
          </button>
        </div>
      </div>
    </div>
  );
};
