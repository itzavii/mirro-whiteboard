import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Check } from 'lucide-react';
import type { UserNotification } from '@mirro/shared';
import { api } from '../lib/api';

interface NotificationBellProps {
  token: string;
  refreshSignal?: number;
}

export const NotificationBell: React.FC<NotificationBellProps> = ({
  token,
  refreshSignal = 0,
}) => {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<UserNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const fetchNotifications = useCallback(async () => {
    try {
      const res = await api.listNotifications(token);
      setNotifications(res.notifications);
      setUnreadCount(res.unread_count);
    } catch {
      // Ignore transient polling failures when offline
    }
  }, [token]);

  useEffect(() => {
    void fetchNotifications();
  }, [fetchNotifications, refreshSignal]);

  useEffect(() => {
    const id = setInterval(() => {
      void fetchNotifications();
    }, 10_000);
    return () => clearInterval(id);
  }, [fetchNotifications]);

  const handleMarkRead = async (n: UserNotification) => {
    if (n.read) return;
    try {
      await api.markNotificationRead(n.id, token);
      setNotifications((prev) =>
        prev.map((item) => (item.id === n.id ? { ...item, read: true } : item)),
      );
      setUnreadCount((c) => Math.max(0, c - 1));
    } catch {
      // Ignore
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Notifications"
        className="relative p-2 rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
      >
        <Bell className="w-4 h-4" />
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 bg-white border border-slate-200 rounded-xl shadow-xl z-40 overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-slate-100 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-900">
              Notifications
            </span>
            <span className="text-[11px] text-slate-500">
              {unreadCount} unread
            </span>
          </div>
          <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
            {notifications.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                No notifications yet.
              </div>
            ) : (
              notifications.map((n) => (
                <div
                  key={n.id}
                  onClick={() => void handleMarkRead(n)}
                  className={`p-3 text-xs cursor-pointer transition flex items-start justify-between gap-2 ${
                    n.read ? 'bg-white text-slate-500' : 'bg-indigo-50/60 text-slate-900'
                  }`}
                >
                  <div className="space-y-1">
                    <div className="font-medium leading-snug">{n.message}</div>
                    <div className="text-[10px] text-slate-400">
                      {n.board_title ? `${n.board_title} • ` : ''}
                      {new Date(n.created_at).toLocaleString()}
                    </div>
                  </div>
                  {!n.read && (
                    <span
                      title="Mark read"
                      className="p-1 rounded-full text-indigo-600 shrink-0"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </span>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
