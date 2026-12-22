import React, { useEffect, useState } from 'react';
import { api, getStoredToken, setStoredToken, User } from './lib/api';
import { AuthPage } from './pages/AuthPage';
import { BoardPage } from './pages/BoardPage';
import { DashboardPage } from './pages/DashboardPage';

interface RouteState {
  pathname: string;
  queryToken: string | null;
  shareToken: string | null;
}

function readRoute(): RouteState {
  const params = new URLSearchParams(window.location.search);
  return {
    pathname: window.location.pathname,
    queryToken: params.get('token'),
    shareToken: params.get('share'),
  };
}

export const App: React.FC = () => {
  const [route, setRoute] = useState<RouteState>(readRoute);
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  useEffect(() => {
    const onPopState = () => setRoute(readRoute());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function verifySession() {
      const effectiveToken = route.queryToken ?? getStoredToken();
      if (!effectiveToken) {
        setAuthChecked(true);
        return;
      }
      if (route.queryToken) {
        setStoredToken(route.queryToken);
      }
      try {
        const res = await api.me(effectiveToken);
        if (!cancelled) setUser(res.user);
      } catch {
        if (!cancelled) {
          setStoredToken(null);
          setUser(null);
        }
      } finally {
        if (!cancelled) setAuthChecked(true);
      }
    }
    void verifySession();
    return () => {
      cancelled = true;
    };
  }, [route.queryToken]);

  const navigate = (path: string) => {
    window.history.pushState({}, '', path);
    setRoute(readRoute());
  };

  if (!authChecked) {
    return (
      <div className="h-screen flex items-center justify-center bg-slate-50 text-slate-500 text-sm">
        Loading Mirro...
      </div>
    );
  }

  const boardMatch = /^\/board\/([^/]+)\/?$/.exec(route.pathname);

  if (boardMatch) {
    const boardId = decodeURIComponent(boardMatch[1]);
    if (!user && !route.queryToken) {
      return (
        <AuthPage
          onAuthenticated={(token, nextUser) => {
            setStoredToken(token);
            setUser(nextUser);
          }}
        />
      );
    }
    return (
      <BoardPage
        boardId={boardId}
        tokenOverride={route.queryToken}
        shareToken={route.shareToken}
        currentUser={user}
        onBackToDashboard={() => navigate('/')}
      />
    );
  }

  if (!user) {
    return (
      <AuthPage
        onAuthenticated={(token, nextUser, redirectBoardId) => {
          setStoredToken(token);
          setUser(nextUser);
          if (redirectBoardId) {
            navigate(`/board/${redirectBoardId}`);
          }
        }}
      />
    );
  }

  return (
    <DashboardPage
      user={user}
      onOpenBoard={(boardId) => navigate(`/board/${boardId}`)}
      onLogout={() => {
        setStoredToken(null);
        setUser(null);
        navigate('/');
      }}
    />
  );
};

export default App;
