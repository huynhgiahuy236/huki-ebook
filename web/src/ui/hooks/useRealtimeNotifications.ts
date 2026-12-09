'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { apiClient } from '../api/apiClient';
import { tokenStorage } from '../api/tokenStorage';
import { soundEffects } from '../utils/soundEffects';
import { useToast } from '../context/ToastContext';
import { realtimeSyncBus } from '../services/realtimeSyncBus';
import { markNotificationSocketActive } from './useFlashSaleRealtimeSync';

export interface RealtimeNotification {
  id: string;
  recipientId: string;
  recipientType: 'USER' | 'BUSINESS' | 'DELIVERY' | 'ADMIN' | 'ALL';
  senderType: 'SYSTEM' | 'ADMIN' | 'SELLER' | 'SHIPPER' | 'USER';
  senderId?: string;
  senderName?: string;
  senderAvatar?: string;
  category: 'AUTO_LIFECYCLE' | 'AUTO_WATCHDOG' | 'MANUAL_DIRECT' | 'MANUAL_BROADCAST';
  priority: 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';
  type: string;
  title: string;
  message: string;
  payload?: Record<string, unknown>;
  imageUrl?: string;
  actionUrl?: string;
  isRead: boolean;
  readAt?: string;
  createdAt: string;
}

export interface UseRealtimeNotificationsOptions {
  autoFetch?: boolean;
  limit?: number;
  recipientType?: 'USER' | 'BUSINESS' | 'DELIVERY' | 'ADMIN';
  isReadFilter?: boolean;
}

function publishEscrowRealtimeEvent(eventType: string, payload: Record<string, unknown>) {
  realtimeSyncBus.publish('ESCROW_UPDATED', payload);
  realtimeSyncBus.publish('ORDER_STATUS_CHANGED', payload);

  switch (eventType) {
    case 'ORDER_CREATED':
      realtimeSyncBus.publish('ORDER_CREATED', payload);
      break;
    case 'ORDER_PAID':
    case 'PAYMENT_SUCCEEDED':
      realtimeSyncBus.publish('ORDER_PAYMENT_SUCCEEDED', payload);
      break;
    case 'ORDER_CANCELLED':
      realtimeSyncBus.publish('ORDER_CANCELLED', payload);
      break;
    case 'ORDER_ITEMS_CANCELLED':
      realtimeSyncBus.publish('ORDER_ITEM_CANCELLED', payload);
      break;
    case 'SHIPMENT_DELIVERED':
      realtimeSyncBus.publish('ORDER_DELIVERED', payload);
      break;
    case 'SHIPPER_COD_REMITTED':
    case 'shipper.cod_remitted':
      realtimeSyncBus.publish('SHIPPER_COD_REMITTED', payload);
      break;
    case 'RETURN_REQUESTED':
      realtimeSyncBus.publish('RETURN_REQUESTED', payload);
      break;
    case 'RETURN_FORWARDED':
      realtimeSyncBus.publish('RETURN_FORWARDED', payload);
      realtimeSyncBus.publish('ESCROW_FROZEN', payload);
      break;
    case 'RETURN_SELLER_ACCEPTED':
      realtimeSyncBus.publish('RETURN_SELLER_ACCEPTED', payload);
      break;
    case 'RETURN_SELLER_DISPUTED':
      realtimeSyncBus.publish('RETURN_SELLER_DISPUTED', payload);
      break;
    case 'RETURN_PICKED_UP':
      realtimeSyncBus.publish('RETURN_PICKED_UP', payload);
      break;
    case 'RETURN_DELIVERED_TO_STORE':
      realtimeSyncBus.publish('RETURN_DELIVERED_TO_STORE', payload);
      break;
    case 'RETURN_COMPLETED':
      realtimeSyncBus.publish('RETURN_COMPLETED', payload);
      break;
    case 'DISPUTE_ARBITRATED':
      realtimeSyncBus.publish('DISPUTE_ARBITRATED', payload);
      realtimeSyncBus.publish('RETURN_RESOLVED' as any, payload);
      break;
    case 'ESCROW_STATUS_UPDATED': {
      const targetStatus = String(payload?.status || '').toUpperCase();
      if (targetStatus === 'REFUNDED') {
        realtimeSyncBus.publish('WALLET_BALANCE_UPDATED', payload);
        realtimeSyncBus.publish('RETURN_RESOLVED' as any, payload);
      } else if (targetStatus === 'RELEASED') {
        realtimeSyncBus.publish('ESCROW_RELEASED', payload);
        realtimeSyncBus.publish('WALLET_BALANCE_UPDATED', payload);
        realtimeSyncBus.publish('RETURN_RESOLVED' as any, payload);
      }
      break;
    }
    default:
      break;
  }
}

export function useRealtimeNotifications(options: UseRealtimeNotificationsOptions = {}) {
  const { autoFetch = true, limit = 20, recipientType, isReadFilter } = options;
  const { showToast } = useToast();

  const [notifications, setNotifications] = useState<RealtimeNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isLoadingMore, setIsLoadingMore] = useState<boolean>(false);
  const [isConnected, setIsConnected] = useState<boolean>(false);

  const socketRef = useRef<Socket | null>(null);
  const seenNotifIdsRef = useRef<Set<string>>(new Set());

  // Fetch unread count
  const fetchUnreadCount = useCallback(async () => {
    const token = tokenStorage.getAccessToken();
    if (!token) {
      setUnreadCount(0);
      return;
    }
    try {
      const queryParams = new URLSearchParams();
      if (recipientType) {
        queryParams.set('recipientType', recipientType);
      }
      const qs = queryParams.toString();
      const res = await apiClient<{ count: number }>(`/notifications/unread-count${qs ? `?${qs}` : ''}`);
      if (res && res.data) {
        setUnreadCount(res.data.count ?? 0);
      }
    } catch {
      // Ignore
    }
  }, [recipientType]);

  // Fetch notifications list
  const fetchNotifications = useCallback(
    async (page = 1, append = false, isReadFilter?: boolean) => {
      const token = tokenStorage.getAccessToken();
      if (!token) return;

      if (append) {
        setIsLoadingMore(true);
      } else {
        setIsLoading(true);
      }

      try {
        const queryParams = new URLSearchParams();
        queryParams.set('page', String(page));
        queryParams.set('limit', String(limit));
        if (recipientType) {
          queryParams.set('recipientType', recipientType);
        }
        if (isReadFilter !== undefined) {
          queryParams.set('isRead', String(isReadFilter));
        }

        const res = await apiClient<{
          data: RealtimeNotification[];
          pagination?: { page: number; limit: number; total: number; totalPages: number };
          summary?: { unreadCount: number };
        } | RealtimeNotification[]>(`/notifications?${queryParams.toString()}`);

        if (res && res.data) {
          let items: RealtimeNotification[] = [];
          let total = 0;

          if (Array.isArray(res.data)) {
            items = res.data;
            total = items.length;
          } else {
            const raw = res.data as any;
            items = raw.data || [];
            total = raw.pagination?.total ?? items.length;
          }

          if (append) {
            setNotifications((prev) => {
              const existingIds = new Set(prev.map((n) => n.id));
              const newItems = items.filter((n) => !existingIds.has(n.id));
              return [...prev, ...newItems];
            });
          } else {
            setNotifications(items);
          }

          setCurrentPage(page);
          setTotalCount(total);
          setHasMore(page * limit < total);

          const summaryUnread = (res as any).summary?.unreadCount ?? (res.data as any)?.summary?.unreadCount;
          if (summaryUnread !== undefined) {
            setUnreadCount(summaryUnread);
          }
        }
      } catch {
        // Ignore
      } finally {
        setIsLoading(false);
        setIsLoadingMore(false);
      }
    },
    [limit, recipientType]
  );

  // Load more pages
  const loadMore = useCallback(async () => {
    if (isLoadingMore || !hasMore) return;
    await fetchNotifications(currentPage + 1, true, isReadFilter);
  }, [fetchNotifications, currentPage, hasMore, isLoadingMore, isReadFilter]);

  // Mark single as read
  const markAsRead = useCallback(async (id: string) => {
    try {
      await apiClient(`/notifications/${id}/read`, { method: 'PATCH' });
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, isRead: true } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
      realtimeSyncBus.publish('NOTIFICATIONS_UPDATED');
    } catch (err) {
      console.error('Failed to mark notification as read:', err);
    }
  }, []);

  // Bulk mark multiple as read
  const bulkMarkAsRead = useCallback(async (ids: string[]) => {
    if (!ids || ids.length === 0) return;
    try {
      const idSet = new Set(ids);
      setNotifications((prev) =>
        prev.map((n) => (idSet.has(n.id) ? { ...n, isRead: true } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - ids.length));
      await Promise.allSettled(
        ids.map((id) => apiClient(`/notifications/${id}/read`, { method: 'PATCH' }))
      );
      realtimeSyncBus.publish('NOTIFICATIONS_UPDATED');
    } catch (err) {
      console.error('Failed to bulk mark as read:', err);
    }
  }, []);

  // Delete single notification
  const deleteNotification = useCallback(async (id: string) => {
    try {
      await apiClient(`/notifications/${id}`, { method: 'DELETE' });
      setNotifications((prev) => prev.filter((n) => n.id !== id));
      setTotalCount((prev) => Math.max(0, prev - 1));
      realtimeSyncBus.publish('NOTIFICATIONS_UPDATED');
      return true;
    } catch (err) {
      console.error('Failed to delete notification:', err);
      return false;
    }
  }, []);

  // Bulk delete multiple notifications
  const bulkDelete = useCallback(async (ids: string[]) => {
    if (!ids || ids.length === 0) return;
    try {
      const idSet = new Set(ids);
      setNotifications((prev) => prev.filter((n) => !idSet.has(n.id)));
      setTotalCount((prev) => Math.max(0, prev - ids.length));
      await Promise.allSettled(
        ids.map((id) => apiClient(`/notifications/${id}`, { method: 'DELETE' }))
      );
      realtimeSyncBus.publish('NOTIFICATIONS_UPDATED');
    } catch (err) {
      console.error('Failed to bulk delete notifications:', err);
    }
  }, []);

  // Mark all as read
  const markAllAsRead = useCallback(async () => {
    try {
      await apiClient('/notifications/read-all', {
        method: 'POST',
        body: JSON.stringify({ recipientType }),
      });
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
      realtimeSyncBus.publish('NOTIFICATIONS_UPDATED');
      await fetchUnreadCount();
      if (isReadFilter === false) {
        await fetchNotifications(1, false, false);
      }
    } catch (err) {
      console.error('Failed to mark all notifications as read:', err);
    }
  }, [fetchUnreadCount, fetchNotifications, recipientType, isReadFilter]);

  // Initial load and filter change
  useEffect(() => {
    if (autoFetch) {
      fetchUnreadCount();
      fetchNotifications(1, false, isReadFilter);
    }
  }, [autoFetch, fetchUnreadCount, fetchNotifications, isReadFilter]);

  // Realtime Socket.io listener
  useEffect(() => {
    const token = tokenStorage.getAccessToken();
    if (!token) return;
    markNotificationSocketActive(true);

    let socketUrl = process.env.NEXT_PUBLIC_SOCKET_URL || 'http://localhost:3005';
    if (typeof window !== 'undefined' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
      if (socketUrl.includes('localhost') || socketUrl.includes('127.0.0.1')) {
        socketUrl = window.location.origin;
      }
    }
    const socket = io(`${socketUrl}/notifications`, {
      transports: ['polling', 'websocket'],
      auth: { token },
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 3000,
      reconnectionDelayMax: 30000,
      randomizationFactor: 0.5,
      timeout: 10000,
    });

    socketRef.current = socket;

    socket.on('connect', () => {
      setIsConnected(true);
      // RF-002: Auto-sync inbox & unread badge on connect/reconnect to prevent offline drops
      fetchUnreadCount();
      if (autoFetch) {
        fetchNotifications(1, false, isReadFilter);
      }
    });

    socket.on('disconnect', (reason) => {
      setIsConnected(false);
      if (reason === 'io server disconnect') {
        socket.connect();
      }
    });

    socket.on('connect_error', (err) => {
      setIsConnected(false);
      console.warn('[useRealtimeNotifications] Kết nối socket thông báo đang chờ thử lại:', err?.message || err);
    });

    const handleFocusOrOnline = () => {
      if (document.visibilityState === 'visible' || (typeof navigator !== 'undefined' && navigator.onLine)) {
        fetchUnreadCount();
        if (autoFetch) {
          fetchNotifications(1, false, isReadFilter);
        }
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleFocusOrOnline);
      document.addEventListener('visibilitychange', handleFocusOrOnline);
    }

    socket.on('notification', (newNoti: RealtimeNotification) => {
      // Handle real-time domain events wrapped inside 'notification' channel (backward compatibility)
      if ((newNoti as any)?.event === 'business:follower_updated') {
        realtimeSyncBus.publish('BUSINESS_FOLLOWER_UPDATED', newNoti as any);
        return;
      }

      // Deduplicate by notification id so reconnects or multi-room broadcasts never double-count or double-toast
      if (!newNoti?.id || seenNotifIdsRef.current.has(newNoti.id)) {
        return;
      }
      seenNotifIdsRef.current.add(newNoti.id);
      if (seenNotifIdsRef.current.size > 500) {
        const first = seenNotifIdsRef.current.values().next().value;
        if (first) seenNotifIdsRef.current.delete(first);
      }

      // Filter by recipientType if specified
      if (recipientType) {
        const matches =
          newNoti.recipientType === 'ALL' || newNoti.recipientType === recipientType;
        if (!matches) {
          return;
        }
      }

      // 1. Play priority sound (skip toast & sound if user is already viewing chat page for NEW_MESSAGE)
      const isChatMsg = newNoti.type === 'NEW_MESSAGE';
      const activePath = typeof window !== 'undefined' ? window.location.pathname : '';
      const isOnChatRoute =
        activePath.startsWith('/seller/chat') || activePath.startsWith('/account/messages');

      if (!(isChatMsg && isOnChatRoute)) {
        soundEffects.playPriorityAlert(newNoti.priority || 'NORMAL');
      }

      // 2. Prepend to list & increment unread count only if truly new
      setNotifications((prev) => {
        if (prev.some((n) => n.id === newNoti.id)) return prev;
        if (!newNoti.isRead) {
          setUnreadCount((c) => c + 1);
        }
        setTotalCount((t) => t + 1);
        return [newNoti, ...prev];
      });

      // 4. Show Toast popup with appropriate priority style
      if (!(isChatMsg && isOnChatRoute)) {
        const toastType =
          newNoti.priority === 'CRITICAL'
            ? 'error'
            : newNoti.priority === 'HIGH'
              ? 'warning'
              : 'info';

        const chatMsgId = (newNoti.payload as any)?.message?.id;
        showToast({
          id: isChatMsg && chatMsgId ? `chat_msg_${chatMsgId}` : undefined,
          title: `${newNoti.priority === 'CRITICAL' ? '' : newNoti.priority === 'HIGH' ? '' : ''}${newNoti.title}`,
          message: newNoti.message,
          type: toastType,
          actionUrl: newNoti.actionUrl,
          actionLabel: newNoti.actionUrl ? 'Xem ngay' : undefined,
          duration: newNoti.priority === 'CRITICAL' ? 10000 : 6000,
          playSound: false, // already played priority sound above
        });
      }

      // 5. Broadcast to internal app bus
      realtimeSyncBus.publish('NOTIFICATIONS_UPDATED', newNoti);
      const evtType = String((newNoti.payload as any)?.eventType || '');
      if (evtType === 'AFFILIATE_COMMISSION_AVAILABLE') {
        realtimeSyncBus.publish('WALLET_BALANCE_UPDATED', newNoti.payload as any);
      } else if (evtType === 'AFFILIATE_COMMISSION_CREATED') {
        realtimeSyncBus.publish('AFFILIATE_COMMISSION_CREATED', newNoti.payload as any);
      } else if (
        evtType === 'shipper.cod_remitted' ||
        evtType === 'SHIPPER_COD_REMITTED'
      ) {
        realtimeSyncBus.publish('SHIPPER_COD_REMITTED', newNoti.payload as any);
      } else if (
        evtType === 'AFFILIATE_APPLICATION_SUBMITTED' ||
        newNoti.actionUrl === '/admin/affiliates'
      ) {
        realtimeSyncBus.publish('AFFILIATE_APPLICATION_UPDATED', newNoti.payload as any);
      } else if (evtType === 'business.update_requested' || newNoti.actionUrl === '/admin/business-requests') {
        realtimeSyncBus.publish('BUSINESS_REVISION_SUBMITTED', newNoti.payload as any);
      } else if (
        evtType === 'business.update_approved' ||
        evtType === 'business.update_rejected' ||
        newNoti.actionUrl === '/seller/business/notifications'
      ) {
        realtimeSyncBus.publish('BUSINESS_STATUS_UPDATED', newNoti.payload as any);
      }
      if (
        evtType.startsWith('flash_sale.') ||
        String(newNoti.type || '').toUpperCase() === 'PROMOTION'
      ) {
        realtimeSyncBus.publish('FLASH_SALE_UPDATED', newNoti.payload as any);
      }
      if (newNoti.recipientType === 'ADMIN' || newNoti.type === 'WATCHDOG_ALERT') {
        realtimeSyncBus.publish('MODERATION_UPDATED' as any, newNoti);
      }

      // 6. Map Order / Return / Dispute / Escrow lifecycle Socket events -> realtimeSyncBus
      if (evtType === 'RETURN_FORWARDED') {
        realtimeSyncBus.publish('RETURN_FORWARDED' as any, newNoti.payload as any);
        realtimeSyncBus.publish('RETURN_REQUESTED' as any, newNoti.payload as any);
        realtimeSyncBus.publish('ESCROW_FROZEN' as any, newNoti.payload as any);
      } else if (evtType === 'RETURN_SELLER_ACCEPTED') {
        realtimeSyncBus.publish('RETURN_SELLER_ACCEPTED' as any, newNoti.payload as any);
        realtimeSyncBus.publish('ESCROW_UPDATED' as any, newNoti.payload as any);
      } else if (evtType === 'RETURN_SELLER_DISPUTED') {
        realtimeSyncBus.publish('RETURN_SELLER_DISPUTED' as any, newNoti.payload as any);
        realtimeSyncBus.publish('DISPUTE_RAISED' as any, newNoti.payload as any);
        realtimeSyncBus.publish('ESCROW_UPDATED' as any, newNoti.payload as any);
      } else if (evtType === 'DISPUTE_ARBITRATED' || evtType === 'dispute.resolved') {
        realtimeSyncBus.publish('DISPUTE_ARBITRATED' as any, newNoti.payload as any);
        realtimeSyncBus.publish('ESCROW_UPDATED' as any, newNoti.payload as any);
        realtimeSyncBus.publish('WALLET_BALANCE_UPDATED' as any, newNoti.payload as any);
      } else if (evtType === 'ESCROW_STATUS_UPDATED' || evtType === 'escrow.unfrozen') {
        const escrowTargetStatus = String((newNoti.payload as any)?.status || '');
        realtimeSyncBus.publish('ESCROW_UPDATED' as any, newNoti.payload as any);
        if (escrowTargetStatus === 'REFUNDED') {
          realtimeSyncBus.publish('ESCROW_REFUNDED' as any, newNoti.payload as any);
          realtimeSyncBus.publish('RETURN_RESOLVED' as any, newNoti.payload as any);
          realtimeSyncBus.publish('RETURN_COMPLETED' as any, newNoti.payload as any);
        } else if (escrowTargetStatus === 'RELEASED') {
          realtimeSyncBus.publish('ESCROW_RELEASED' as any, newNoti.payload as any);
          realtimeSyncBus.publish('WALLET_BALANCE_UPDATED' as any, newNoti.payload as any);
          realtimeSyncBus.publish('RETURN_RESOLVED' as any, newNoti.payload as any);
        }
        realtimeSyncBus.publish('ORDER_STATUS_CHANGED' as any, newNoti.payload as any);
      } else if (evtType.startsWith('order.') || evtType.startsWith('shipping.') || evtType.startsWith('payment.')) {
        realtimeSyncBus.publish('ORDER_STATUS_CHANGED' as any, newNoti.payload as any);
        realtimeSyncBus.publish('ESCROW_UPDATED' as any, newNoti.payload as any);
        if (evtType === 'order.paid' || evtType === 'payment.succeeded') {
          realtimeSyncBus.publish('ORDER_PAYMENT_SUCCEEDED' as any, newNoti.payload as any);
        }
      } else if (evtType.startsWith('refund.')) {
        realtimeSyncBus.publish('ORDER_STATUS_CHANGED' as any, newNoti.payload as any);
        realtimeSyncBus.publish('ESCROW_UPDATED' as any, newNoti.payload as any);
      } else if (
        evtType.startsWith('ORDER_') ||
        evtType.startsWith('PAYMENT_') ||
        evtType.startsWith('SHIPMENT_') ||
        evtType.startsWith('SHIPPER_') ||
        evtType.startsWith('RETURN_') ||
        evtType.startsWith('ESCROW_')
      ) {
        publishEscrowRealtimeEvent(evtType, newNoti.payload || {});
      }
    });

    socket.on('escrow:updated', (evt: Record<string, unknown>) => {
      publishEscrowRealtimeEvent(String(evt?.eventType || ''), evt);
    });

    socket.on('flash_sale:updated', (evt: any) => {
      realtimeSyncBus.publish('FLASH_SALE_UPDATED', evt);
    });

    socket.on('voucher:updated', (evt: any) => {
      realtimeSyncBus.publish('VOUCHER_UPDATED', evt);
    });

    socket.on('moderation:created', (evt: any) => {
      realtimeSyncBus.publish('MODERATION_UPDATED' as any, evt);
      realtimeSyncBus.publish('BOOK_REPORTED' as any, evt);
    });

    socket.on('book:reported', (evt: any) => {
      realtimeSyncBus.publish('BOOK_REPORTED' as any, evt);
    });

    socket.on('book:moderated', (evt: any) => {
      realtimeSyncBus.publish('BOOK_MODERATED' as any, evt);
    });

    socket.on('book:updated', (evt: any) => {
      realtimeSyncBus.publish('BOOK_UPDATED', evt);
      if (evt?.drmAction === 'REVOKED' || evt?.drmLocked === true) {
        realtimeSyncBus.publish('DRM_LICENSE_REVOKED', {
          bookId: evt.bookId,
          licenseId: evt.licenseId,
          reason: evt.drmLockReason || 'Ebook đã bị tạm khóa quyền đọc bởi Quản trị viên.',
        });
      } else if (evt?.drmAction === 'RESTORED' || evt?.drmLocked === false) {
        realtimeSyncBus.publish('DRM_LICENSE_RESTORED', {
          bookId: evt.bookId,
          licenseId: evt.licenseId,
        });
      }
    });

    socket.on('book:appealed', (evt: any) => {
      realtimeSyncBus.publish('BOOK_APPEALED' as any, evt);
    });

    socket.on('moderation:resolved', (evt: any) => {
      realtimeSyncBus.publish('MODERATION_UPDATED' as any, evt);
    });

    let lastFollowerEvtKey = '';
    socket.on('business:follower_updated', (evt: any) => {
      const key = `${evt?.businessId || ''}:${evt?.userId || ''}:${evt?.followed}:${evt?.totalFollowers ?? ''}:${evt?.occurredAt || ''}`;
      if (key && key === lastFollowerEvtKey) return;
      lastFollowerEvtKey = key;
      realtimeSyncBus.publish('BUSINESS_FOLLOWER_UPDATED', evt);
    });

    socket.on('notification:revoked', (payload: { id?: string }) => {
      const revokedId = payload?.id;
      if (!revokedId) return;
      seenNotifIdsRef.current.delete(revokedId);
      setNotifications((prev) => {
        const target = prev.find((n) => n.id === revokedId);
        if (target && !target.isRead) {
          setUnreadCount((c) => Math.max(0, c - 1));
        }
        if (target) {
          setTotalCount((t) => Math.max(0, t - 1));
        }
        return prev.filter((n) => n.id !== revokedId);
      });
    });

    socket.on('notification_read', ({ notificationId }: { notificationId: string }) => {
      setNotifications((prev) =>
        prev.map((n) => (n.id === notificationId ? { ...n, isRead: true } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    });

    socket.on('notification_read_all', () => {
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
    });

    // Gentle fallback polling only when offline or socket is disconnected (prevents redundant background reqs)
    const fallbackPoll = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        if (!socketRef.current?.connected) {
          fetchUnreadCount();
          if (autoFetch) {
            fetchNotifications(1, false, isReadFilter);
          }
        }
      }
    }, 30000);

    return () => {
      clearInterval(fallbackPoll);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleFocusOrOnline);
        document.removeEventListener('visibilitychange', handleFocusOrOnline);
      }
      socket.disconnect();
      socketRef.current = null;
      markNotificationSocketActive(false);
    };
  }, [showToast, recipientType]);

  // Sync across tabs via realtimeSyncBus
  useEffect(() => {
    const unsub = realtimeSyncBus.subscribe((msg) => {
      if (msg.type === 'NOTIFICATIONS_UPDATED') {
        fetchUnreadCount();
      }
    });
    return () => unsub();
  }, [fetchUnreadCount]);

  return {
    notifications,
    unreadCount,
    totalCount,
    hasMore,
    isLoading,
    isLoadingMore,
    isConnected,
    markAsRead,
    bulkMarkAsRead,
    deleteNotification,
    bulkDelete,
    markAllAsRead,
    loadMore,
    refresh: () => fetchNotifications(1, false, isReadFilter),
    fetchUnreadCount,
  };
}
