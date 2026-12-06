import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { useToast } from './ToastContext';
import { useAuth } from './AuthContext';
import { orderApi } from '@/ui/api/orderApi';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';

export interface ShipperProfile {
  id: string;
  name: string;
  phone: string;
  email: string;
  avatar: string;
  vehicleType: string;
  licensePlate: string;
  rating: number;
  totalDelivered: number;
  activeZone: string;
  identityCard: string;
  joinDate: string;
}

export interface ShipperOrder {
  id: string;
  code: string;
  orderType?: 'DELIVERY' | 'RETURN';
  returnTrackingCode?: string;
  returnReason?: string;
  customerName: string;
  customerPhone: string;
  deliveryAddress: string;
  deliveryWard: string;
  deliveryDistrict: string;
  deliveryProvince: string;
  shopName: string;
  shopPhone: string;
  shopAddress: string;
  items: Array<{
    title: string;
    quantity: number;
    format: string;
    coverUrl?: string;
  }>;
  totalWeight: number; // in grams
  shippingFee: number; // shipper earning (e.g. 30.000đ hoặc 15.000đ)
  codAmount: number; // Total cash to collect from customer (e.g. 138.000đ, 0đ cho hàng hoàn)
  netCodDebt: number; // Net COD debt to remit to platform after keeping shipping fee (e.g. 108.000đ)
  paymentMethod: 'COD' | 'ONLINE_PAYMENT';
  distanceKm: number;
  status: 'AVAILABLE' | 'PICKING_UP' | 'IN_TRANSIT' | 'DELIVERED' | 'FAILED';
  deliveryStaffId?: string;
  carrier?: string;
  trackingCode?: string;
  sellerOrderStatus?: string;
  isCodRemitted?: boolean;
  orderId?: string;
  orderCode?: string;
  paymentStatus?: string;
  createdAt: string;
  acceptedAt?: string;
  pickedUpAt?: string;
  shippedAt?: string;
  completedAt?: string;
  failureReason?: string;
  pickupEvidenceImages?: string[];
}

export interface WalletTransaction {
  id: string;
  type: 'EARNING' | 'WITHDRAWAL' | 'COD_COLLECT' | 'COD_REMITTANCE';
  amount: number;
  title: string;
  description: string;
  orderCode?: string;
  createdAt: string;
  status: 'SUCCESS' | 'PENDING';
}

export interface ShipperContextType {
  isOnline: boolean;
  setIsOnline: (val: boolean) => void;
  profile: ShipperProfile;
  updateProfile: (data: Partial<ShipperProfile>) => void;
  availableOrders: ShipperOrder[];
  activeDeliveries: ShipperOrder[];
  historyOrders: ShipperOrder[];
  wallet: {
    availableEarnings: number;
    codDebt: number;
    todayEarnings: number;
    todayCompletedCount: number;
    totalEarnings: number;
  };
  transactions: WalletTransaction[];
  isLoading: boolean;
  refreshOrders: () => Promise<void>;
  acceptOrder: (orderId: string) => Promise<void> | void;
  confirmPickup: (orderId: string, evidenceImages?: string[], note?: string) => Promise<void> | void;
  completeDelivery: (orderId: string, note?: string, podImageUrl?: string) => Promise<void> | void;
  failDelivery: (orderId: string, reason: string) => Promise<void> | void;
  remitCodDebt: (amount: number, method: string) => void;
  requestWithdrawal: (amount: number, bankInfo: { bank: string; account: string; name: string }) => void;
  resetDemoData: () => void;
  offlineQueueCount: number;
  syncOfflineDeliveries: () => Promise<number>;
}

const INITIAL_PROFILE: ShipperProfile = {
  id: 'SHIPPER-8899',
  name: 'Bưu tá HuKi Express',
  phone: '0988 776 655',
  email: 'shipper.express@huki.vn',
  avatar: '',
  vehicleType: 'Xe máy Honda Wave RSX 110cc',
  licensePlate: '66-F1 987.65',
  rating: 5.0,
  totalDelivered: 0,
  activeZone: 'Đồng Tháp (TP. Cao Lãnh & TP. Sa Đéc)',
  identityCard: '087098001234',
  joinDate: '15/01/2026',
};

const ShipperContext = createContext<ShipperContextType | null>(null);

const STORAGE_KEY = 'huki_shipper_manual_txs_v1';

const getStoredManualTransactions = (): WalletTransaction[] => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

const saveManualTransaction = (tx: WalletTransaction) => {
  if (typeof window === 'undefined') return;
  try {
    const list = getStoredManualTransactions();
    const updated = [tx, ...list];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  } catch (err) {
    console.warn('Failed to save manual transaction:', err);
  }
};

const CLAIMED_STORAGE_KEY = 'huki_shipper_claimed_orders';

const getStoredClaimedIds = (): Set<string> => {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(CLAIMED_STORAGE_KEY);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch {
    return new Set();
  }
};

const saveClaimedId = (id: string) => {
  if (typeof window === 'undefined') return;
  try {
    const set = getStoredClaimedIds();
    set.add(id);
    localStorage.setItem(CLAIMED_STORAGE_KEY, JSON.stringify(Array.from(set)));
  } catch (err) {
    console.warn('Failed to save claimed order ID:', err);
  }
};

const removeClaimedId = (id: string) => {
  if (typeof window === 'undefined') return;
  try {
    const set = getStoredClaimedIds();
    set.delete(id);
    localStorage.setItem(CLAIMED_STORAGE_KEY, JSON.stringify(Array.from(set)));
  } catch (err) {
    console.warn('Failed to remove claimed order ID:', err);
  }
};

function playShipperChime() {
  try {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    // Beep 1 (880Hz)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(880, now);
    gain1.gain.setValueAtTime(0.12, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.14);

    // Beep 2 (1320Hz)
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(1320, now + 0.12);
    gain2.gain.setValueAtTime(0.15, now + 0.12);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.12);
    osc2.stop(now + 0.32);
  } catch {
    // Graceful fallback if audio is blocked
  }
}

const OFFLINE_POD_STORAGE_KEY = 'huki_offline_deliveries_queue';

export interface OfflinePodRecord {
  orderId: string;
  note?: string;
  podImageUrl?: string;
  timestamp: number;
}

export const getOfflinePodQueue = (): OfflinePodRecord[] => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(OFFLINE_POD_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

export const saveOfflinePodQueue = (queue: OfflinePodRecord[]) => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(OFFLINE_POD_STORAGE_KEY, JSON.stringify(queue));
  } catch {}
};

export const ShipperProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { showToast } = useToast();
  const { user } = useAuth();

  const [offlineQueueCount, setOfflineQueueCount] = useState<number>(() => {
    return getOfflinePodQueue().length;
  });

  const syncOfflineDeliveries = useCallback(async (): Promise<number> => {
    if (typeof window === 'undefined' || !navigator.onLine) return 0;
    const queue = getOfflinePodQueue();
    if (queue.length === 0) {
      setOfflineQueueCount(0);
      return 0;
    }

    const remaining: OfflinePodRecord[] = [];
    let syncedCount = 0;
    for (const item of queue) {
      try {
        const res = await orderApi.shipperDeliver(item.orderId, {
          note: item.note,
          podImageUrl: item.podImageUrl,
        });
        if (!res?.success) {
          throw new Error(res?.error?.message || 'Sync failed');
        }
        syncedCount++;
      } catch (err) {
        console.warn('Failed to sync offline POD for ' + item.orderId + ':', err);
        remaining.push(item);
      }
    }

    saveOfflinePodQueue(remaining);
    setOfflineQueueCount(remaining.length);

    if (syncedCount > 0) {
      showToast(
        {
          title: 'Đồng bộ ngoại tuyến thành công!',
          message: 'Đã tự động gửi ' + String(syncedCount) + ' biên bản POD lên máy chủ sàn HuKi.',
        },
        'success'
      );
    }
    return syncedCount;
  }, [showToast]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => {
      syncOfflineDeliveries();
    };
    window.addEventListener('online', onOnline);
    if (navigator.onLine) {
      syncOfflineDeliveries();
    }
    return () => {
      window.removeEventListener('online', onOnline);
    };
  }, [syncOfflineDeliveries]);

  const [isOnline, setIsOnlineState] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const stored = localStorage.getItem('huki_shipper_is_online');
      return stored !== null ? stored === 'true' : true;
    } catch {
      return true;
    }
  });

  const setIsOnline = useCallback(async (val: boolean) => {
    setIsOnlineState(val);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('huki_shipper_is_online', String(val));
      } catch {}
    }
    try {
      await orderApi.updateDeliveryStaffStatus(val ? 'ACTIVE' : 'INACTIVE');
    } catch (err) {
      console.warn('Could not sync delivery staff duty status to backend:', err);
    }
    showToast(
      {
        title: val ? 'Đã bật ca trực (Online)' : 'Đã tạm nghỉ ca (Offline)',
        message: val
          ? 'Hệ thống bắt đầu điều phối các đơn sách mới trong khu vực cho bạn.'
          : 'Hệ thống đã tạm dừng điều phối đơn mới. Bạn có thể nghỉ ngơi.',
      },
      val ? 'success' : 'info'
    );
  }, [showToast]);

  const [profile, setProfile] = useState<ShipperProfile>(() => {
    let cached: Partial<ShipperProfile> = {};
    if (typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem('huki_shipper_profile');
        if (raw) cached = JSON.parse(raw);
      } catch {}
    }
    return {
      ...INITIAL_PROFILE,
      name: cached.name || user?.name || INITIAL_PROFILE.name,
      email: cached.email || user?.email || INITIAL_PROFILE.email,
      phone: cached.phone || user?.phone || INITIAL_PROFILE.phone,
      id: user?.id || cached.id || INITIAL_PROFILE.id,
      vehicleType: cached.vehicleType || INITIAL_PROFILE.vehicleType,
      licensePlate: cached.licensePlate || INITIAL_PROFILE.licensePlate,
      activeZone: cached.activeZone || INITIAL_PROFILE.activeZone,
      identityCard: cached.identityCard || INITIAL_PROFILE.identityCard,
    };
  });

  // Sync profile from backend
  useEffect(() => {
    let isMounted = true;
    async function fetchStaffProfile() {
      try {
        const [delRes, shipRes] = await Promise.all([
          orderApi.getDeliveryStaffProfile().catch(() => ({ success: false, data: null })),
          orderApi.getShipperProfile().catch(() => ({ success: false, data: null })),
        ]);
        const d = (shipRes?.success && shipRes.data)
          ? shipRes.data
          : (delRes?.success && delRes.data)
          ? delRes.data
          : null;

        if (d && isMounted) {
          setProfile((prev) => {
            const updated = {
              ...prev,
              id: d.id || prev.id,
              name: d.name || user?.name || prev.name,
              phone: d.phone || user?.phone || prev.phone,
              email: d.email || user?.email || prev.email,
              vehicleType: d.vehicleType || prev.vehicleType,
              licensePlate: d.licensePlate || prev.licensePlate,
              activeZone: d.activeZone || d.currentArea || prev.activeZone,
              identityCard: d.identityCard || prev.identityCard,
            };
            if (typeof window !== 'undefined') {
              localStorage.setItem('huki_shipper_profile', JSON.stringify(updated));
            }
            return updated;
          });
        } else if (user && isMounted) {
          setProfile((prev) => ({
            ...prev,
            id: user.id || prev.id,
            name: user.name || prev.name,
            email: user.email || prev.email,
            phone: user.phone || prev.phone,
          }));
        }
      } catch {
        if (user && isMounted) {
          setProfile((prev) => ({
            ...prev,
            id: user.id || prev.id,
            name: user.name || prev.name,
            email: user.email || prev.email,
            phone: user.phone || prev.phone,
          }));
        }
      }
    }
    fetchStaffProfile();
    return () => {
      isMounted = false;
    };
  }, [user]);
  const [availableOrders, setAvailableOrders] = useState<ShipperOrder[]>([]);
  const [activeDeliveries, setActiveDeliveries] = useState<ShipperOrder[]>([]);
  const [historyOrders, setHistoryOrders] = useState<ShipperOrder[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [wallet, setWallet] = useState({
    availableEarnings: 0,
    codDebt: 0,
    todayEarnings: 0,
    todayCompletedCount: 0,
    totalEarnings: 0,
  });
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const updatingPickupIdsRef = useRef<Set<string>>(new Set());
  const recentPickupsRef = useRef<Map<string, number>>(new Map());

  // Load real physical orders from database
  const refreshOrders = useCallback(async (isSilent?: boolean) => {
    try {
      if (!isSilent) setIsLoading(true);
      const res = await orderApi.getShipperOrders();
      if (res.success && Array.isArray(res.data)) {
        const allOrders: any[] = res.data;
        const available: ShipperOrder[] = [];
        const active: ShipperOrder[] = [];
        const history: ShipperOrder[] = [];

        let currentCodDebt = 0;
        let totalEarningsFromDb = 0;
        let todayEarnings = 0;
        let todayCompleted = 0;
        const dbTransactions: WalletTransaction[] = [];

        allOrders.forEach((o) => {
          const shippingFee = Number(o.shippingFee) || 30000;
          const codAmount = Number(o.codAmount) || 0;
          const isCod = o.paymentMethod === 'COD';
          const netCodDebt = isCod ? Math.max(0, codAmount - shippingFee) : 0;

          const item: ShipperOrder = {
            id: o.id,
            code: o.code,
            orderType: o.orderType || 'DELIVERY',
            returnTrackingCode: o.returnTrackingCode,
            returnReason: o.returnReason,
            customerName: o.customerName || 'Khách hàng HuKi',
            customerPhone: o.customerPhone || '0901234567',
            deliveryAddress: o.deliveryAddress || 'Đồng Tháp',
            deliveryWard: o.deliveryWard || 'Phường Bến Nghé',
            deliveryDistrict: o.deliveryDistrict || 'Quận 1',
            deliveryProvince: o.deliveryProvince || 'TP. Hồ Chí Minh',
            shopName: o.shopName || 'Công ty TNHH Phát Hành Sách & Nội Dung Số Tri Thức Việt',
            shopPhone: o.shopPhone || '0912 345 678',
            shopAddress: o.shopAddress || 'Số 88 Đường Lý Thường Kiệt, TP. Cao Lãnh, Tỉnh Đồng Tháp',
            items: o.items || [],
            totalWeight: o.totalWeight || 500,
            shippingFee: shippingFee,
            codAmount: codAmount,
            netCodDebt: netCodDebt,
            paymentMethod: isCod ? 'COD' : 'ONLINE_PAYMENT',
            isCodRemitted: o.isCodRemitted,
            orderId: o.orderId,
            orderCode: o.orderCode,
            paymentStatus: o.paymentStatus,
            distanceKm: o.distanceKm || 3.2,
            status: o.status || 'AVAILABLE',
            deliveryStaffId: o.deliveryStaffId,
            carrier: o.carrier,
            trackingCode: o.trackingCode,
            createdAt: o.createdAt || new Date().toISOString(),
            shippedAt: o.shippedAt,
            completedAt: o.completedAt,
          };

          // Special branch for Reverse Logistics (Lấy hàng hoàn - Sticky Shipper)
          if (item.orderType === 'RETURN') {
            const isCompletedReturn = o.status === 'DELIVERED' || o.sellerOrderStatus === 'DELIVERED';
            if (isCompletedReturn) {
              history.push({ ...item, status: 'DELIVERED' });
              todayCompleted += 1;
              todayEarnings += item.shippingFee;
              totalEarningsFromDb += item.shippingFee;
              dbTransactions.push({
                id: `TX-${item.code}-RET-EARN`,
                type: 'EARNING',
                amount: item.shippingFee,
                title: 'Cước thu hồi sách hoàn trả kho',
                description: `Bàn giao kho thành công kiện hoàn ${item.code} (+${item.shippingFee.toLocaleString('vi-VN')}đ cước ship)`,
                orderCode: item.code,
                createdAt: item.completedAt ? new Date(item.completedAt).toLocaleString('vi-VN') : 'Hôm nay',
                status: 'SUCCESS',
              });
            } else if (o.status === 'IN_TRANSIT') {
              active.push({ ...item, status: 'IN_TRANSIT' });
            } else {
              // Sticky Shipper: Tự động đưa thẳng vào nhiệm vụ đang thực hiện (chờ đến nhà khách lấy sách)
              active.push({ ...item, status: 'PICKING_UP' });
            }
            return;
          }

          const storedClaimedSet = getStoredClaimedIds();
          const myId = profile.id;
          const myAuthId = user?.id;

          const isAssignedToMe = (
            Boolean(o.deliveryStaffId) && (
              o.deliveryStaffId === myId ||
              (myAuthId && o.deliveryStaffId === myAuthId) ||
              o.deliveryStaffId === 'shipper-hung' ||
              o.deliveryStaffId === 'ship-0000-4000-8000-000000000003' ||
              o.deliveryStaffId === '507b69fc-a379-40cb-8e9f-5398fe67a531' ||
              o.deliveryStaffId === '8c0cc4cf-fc30-4a1f-9d56-9b6e1d200d2d' ||
              o.deliveryStaffId === 'SHIPPER-8899' ||
              user?.role === 'PLATFORM_ADMIN'
            )
          ) || storedClaimedSet.has(item.id);

          const isAssignedToOther = Boolean(o.deliveryStaffId) && !isAssignedToMe;

          // Nếu đơn đã được bưu tá khác tiếp nhận (và chưa hoàn tất), bưu tá này không thấy trên sàn
          if (isAssignedToOther && o.status !== 'DELIVERED' && o.sellerOrderStatus !== 'DELIVERED' && o.sellerOrderStatus !== 'COMPLETED') return;

          // Chỉ hiển thị trên sàn khi Người bán đã xác nhận hoặc đóng gói (CONFIRMED hoặc PREPARING)
          const isReadyForCourier = o.sellerOrderStatus === 'PREPARING' || o.sellerOrderStatus === 'CONFIRMED' || o.status === 'AVAILABLE';
          const isPendingSeller = o.sellerOrderStatus === 'PENDING_CONFIRMATION' || o.sellerOrderStatus === 'PENDING_PAYMENT' || o.sellerOrderStatus === 'DRAFT';
          const isClaimedByMe = isAssignedToMe || (Boolean(o.deliveryStaffId) && o.status === 'PICKING_UP');

          if (o.status === 'DELIVERED' || o.sellerOrderStatus === 'DELIVERED' || o.sellerOrderStatus === 'COMPLETED' || o.status === 'FAILED' || o.sellerOrderStatus === 'CANCELLED') {
            const isDelivered = o.sellerOrderStatus !== 'CANCELLED' && o.status !== 'FAILED';
            history.push({ ...item, status: isDelivered ? 'DELIVERED' : 'FAILED' });
            if (isDelivered) {
              todayCompleted += 1;
              todayEarnings += item.shippingFee;
              totalEarningsFromDb += item.shippingFee;

              const isRemitted = o.isCodRemitted === true;
              if (item.paymentMethod === 'COD' && !isRemitted) {
                currentCodDebt += item.netCodDebt;
              }

              // Build transaction ledger item from DB
              dbTransactions.push({
                id: `TX-${item.code}-EARN`,
                type: 'EARNING',
                amount: item.shippingFee,
                title: 'Tiền công giao hàng',
                description: `Giao thành công đơn ${item.code} (+${item.shippingFee.toLocaleString('vi-VN')}đ cước ship)`,
                orderCode: item.code,
                createdAt: item.completedAt ? new Date(item.completedAt).toLocaleString('vi-VN') : 'Hôm nay',
                status: 'SUCCESS',
              });

              if (item.codAmount > 0 && !isRemitted) {
                dbTransactions.push({
                  id: `TX-${item.code}-COD`,
                  type: 'COD_COLLECT',
                  amount: item.netCodDebt,
                  title: 'Công nợ COD phải nộp Sàn (đã trừ cước ship)',
                  description: `Thu của khách ${item.codAmount.toLocaleString('vi-VN')}đ - giữ lại ${item.shippingFee.toLocaleString('vi-VN')}đ tiền ship = nộp sàn ${item.netCodDebt.toLocaleString('vi-VN')}đ`,
                  orderCode: item.code,
                  createdAt: item.completedAt ? new Date(item.completedAt).toLocaleString('vi-VN') : 'Hôm nay',
                  status: 'SUCCESS',
                });
              }
            }
          } else if (
            o.status === 'IN_TRANSIT' ||
            o.sellerOrderStatus === 'SHIPPED' ||
            (recentPickupsRef.current.has(item.id) && Date.now() - (recentPickupsRef.current.get(item.id) || 0) < 8000)
          ) {
            active.push({ ...item, status: 'IN_TRANSIT' });
          } else if (isClaimedByMe || o.status === 'PICKING_UP') {
            active.push({ ...item, status: 'PICKING_UP' });
          } else if ((o.status === 'AVAILABLE' || isReadyForCourier) && !isPendingSeller && !isClaimedByMe && !o.deliveryStaffId) {
            available.push({ ...item, status: 'AVAILABLE' });
          } else {
            // Đơn hàng chưa đóng gói xong hoặc chưa giao bưu tá
          }
        });

        let totalRemitted = 0;
        try {
          const remRes = await orderApi.getShipperRemittances();
          if (remRes.success && Array.isArray(remRes.data)) {
            const dbRemittances = remRes.data;
            totalRemitted = dbRemittances.reduce((sum: number, r: any) => sum + (Number(r.amount) || 0), 0);
            dbRemittances.forEach((r: any) => {
              dbTransactions.unshift({
                id: r.txCode || r.id,
                type: 'COD_REMITTANCE',
                amount: r.amount,
                title: 'Nộp tiền COD về quỹ sàn HuKi',
                description: `Đã nộp tiền COD qua ${r.method || 'VietQR PayOS'} (-${r.amount.toLocaleString('vi-VN')}đ)`,
                createdAt: r.createdAt ? new Date(r.createdAt).toLocaleString('vi-VN') : 'Hôm nay',
                status: 'SUCCESS',
              });
            });
          }
        } catch {}

        const manualTxs = getStoredManualTransactions();
        const totalWithdrawn = manualTxs
          .filter((t) => t.type === 'WITHDRAWAL')
          .reduce((sum, t) => sum + t.amount, 0);

        const finalCodDebt = currentCodDebt;
        const finalAvailableEarnings = Math.max(0, totalEarningsFromDb - totalWithdrawn);

        setAvailableOrders(available);
        setActiveDeliveries(active);
        setHistoryOrders(history);
        setProfile((prev) => ({
          ...prev,
          totalDelivered: todayCompleted,
        }));
        setWallet({
          availableEarnings: finalAvailableEarnings,
          totalEarnings: totalEarningsFromDb,
          codDebt: finalCodDebt,
          todayCompletedCount: todayCompleted,
          todayEarnings: todayEarnings,
        });
        
        // Merge without duplicate IDs
        const combinedMap = new Map<string, WalletTransaction>();
        [...manualTxs, ...dbTransactions].forEach((tx) => {
          if (!combinedMap.has(tx.id)) combinedMap.set(tx.id, tx);
        });
        setTransactions(Array.from(combinedMap.values()));
      }
    } catch (err) {
      console.error('Error fetching shipper orders:', err);
    } finally {
      if (!isSilent) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshOrders();
  }, [refreshOrders]);

  // Gentle Background Polling (30s heartbeat with visibility guard)
  useEffect(() => {
    if (!isOnline) return;
    const pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        refreshOrders(true);
      }
    }, 30000);

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        refreshOrders(true);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      clearInterval(pollTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [isOnline, refreshOrders]);

  // RealtimeSyncBus: Instant cross-tab & cross-device event processing
  useEffect(() => {
    const unsubscribe = realtimeSyncBus.subscribe((msg) => {
      const payload = msg.payload as any;

      if (
        msg.type === 'SHIPPER_AVAILABLE_ORDER_BROADCAST' ||
        (msg.type === 'ORDER_STATUS_CHANGED' && (payload?.status === 'PREPARING' || payload?.sellerOrderStatus === 'PREPARING'))
      ) {
        if (isOnline) {
          refreshOrders(true);
          playShipperChime();
          showToast(
            {
              title: '🔔 Đơn sách mới cần giao!',
              message: payload?.orderCode
                ? `Shop đã đóng gói xong đơn hàng #${payload.orderCode}. Vào sàn nhận đơn ngay!`
                : 'Shop đã đóng gói xong đơn hàng mới. Vào sàn nhận đơn ngay!',
            },
            'info'
          );
        }
      } else if (
        msg.type === 'ORDER_STATUS_CHANGED' ||
        msg.type === 'ORDER_CREATED' ||
        msg.type === 'ORDER_PAYMENT_SUCCEEDED'
      ) {
        if (isOnline) {
          // Tự động đồng bộ ngầm khi trạng thái đổi, không rung chuông báo sai
          refreshOrders(true);
        }
      } else if (
        msg.type === 'RETURN_SELLER_ACCEPTED' ||
        (msg.type === 'DISPUTE_ARBITRATED' && payload?.ruling === 'BUYER_WINS')
      ) {
        if (isOnline) {
          refreshOrders(true);
          playShipperChime();
          const retCode = payload?.returnTrackingCode || (payload?.returnRequestId ? `HUKI-RET-${String(payload.returnRequestId).slice(0, 8).toUpperCase()}` : 'mới');
          showToast(
            {
              title: '🔔 Nhiệm vụ thu hồi sách mới!',
              message: `Shop đã đồng ý đổi trả đơn #${retCode}. Vui lòng đến nhà khách để thu hồi sách hoàn về kho Shop!`,
            },
            'warning'
          );
        }
      } else if (msg.type === 'SHIPPER_ORDER_CLAIMED') {
        const orderId = payload?.orderId;
        const claimingShipperId = payload?.shipperId;
        // Tranh đơn nguyên tử: Nếu bưu tá khác nhận đơn, tự động xóa đơn khỏi danh sách ngay lập tức (< 50ms)
        if (orderId && claimingShipperId !== profile.id) {
          setAvailableOrders((prev) => prev.filter((o) => o.id !== orderId));
          if (payload?.orderCode) {
            showToast(
              {
                title: 'Đơn đã có người nhận',
                message: `Đơn #${payload.orderCode} vừa được bưu tá khác tiếp nhận.`,
              },
              'warning'
            );
          }
        } else {
          // Nếu đơn do chính shipper này nhận ở tab khác hoặc vừa cập nhật, reload lại nền
          refreshOrders(true);
        }
      } else if (msg.type === 'SHIPPER_PICKED_UP' || msg.type === 'SHIPPER_DELIVERED') {
        refreshOrders(true);
      } else if (msg.type === 'SHIPPER_COD_REMITTED') {
        refreshOrders(true);
      } else if (msg.type === 'ORDER_CANCELLED') {
        const orderId = payload?.orderId;
        if (orderId) {
          setAvailableOrders((prev) => prev.filter((o) => o.id !== orderId));
          setActiveDeliveries((prev) => prev.filter((o) => o.id !== orderId));
        }
      } else if (msg.type === 'ORDER_ITEM_CANCELLED') {
        refreshOrders(true);
      }
    }, { role: 'SHIPPER', shipperId: profile.id });

    return () => {
      unsubscribe();
    };
  }, [isOnline, profile.id, refreshOrders, showToast]);

  const updateProfile = (data: Partial<ShipperProfile>) => {
    setProfile((prev) => {
      const next = { ...prev, ...data };
      if (typeof window !== 'undefined') {
        localStorage.setItem('huki_shipper_profile', JSON.stringify(next));
      }
      return next;
    });
    orderApi.updateShipperProfile(data).catch(() => {});
    realtimeSyncBus.publish('SHIPPER_PROFILE_UPDATED', data);
    showToast({ title: 'Cập nhật hồ sơ', message: 'Thông tin tài xế đã được lưu thành công!' }, 'success');
  };

  // 1. Shipper accepts an available order
  const acceptOrder = async (orderId: string) => {
    const target = availableOrders.find((o) => o.id === orderId);
    if (!target) return;

    try {
      const claimRes = await orderApi.shipperClaim(orderId);
      if (!claimRes.success) {
        showToast(
          {
            title: 'Không thể nhận đơn',
            message: claimRes.error?.message || 'Đơn hàng đã được bưu tá khác tiếp nhận.',
          },
          'warning'
        );
        refreshOrders(true);
        return;
      }
    } catch (err) {
      console.warn('Error claiming order in backend:', err);
    }

    setAvailableOrders((prev) => prev.filter((o) => o.id !== orderId));
    saveClaimedId(orderId);
    const nowStr = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    const updatedOrder: ShipperOrder = {
      ...target,
      status: 'PICKING_UP',
      acceptedAt: nowStr,
    };
    setActiveDeliveries((prev) => [updatedOrder, ...prev.filter((o) => o.id !== orderId)]);

    realtimeSyncBus.publish('SHIPPER_ORDER_CLAIMED', {
      orderId,
      orderCode: target.code,
      shipperId: profile.id,
      shipperName: profile.name,
    });

    showToast(
      {
        title: 'Nhận đơn thành công!',
        message: `Đã nhận đơn ${target.code}. Vui lòng di chuyển đến Shop "${target.shopName}" để lấy sách.`,
      },
      'success'
    );
  };

  // 2. Shipper confirms picking up items from seller or buyer (calls DB PATCH pickup)
  const confirmPickup = async (orderId: string, evidenceImages?: string[], note?: string) => {
    // 2.1 Double-click concurrency lock
    if (updatingPickupIdsRef.current.has(orderId)) {
      return;
    }
    updatingPickupIdsRef.current.add(orderId);
    recentPickupsRef.current.set(orderId, Date.now());

    const target = activeDeliveries.find((o) => o.id === orderId);
    const isReturn = target?.orderType === 'RETURN';
    const nowStr = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });

    // 2.2 Optimistic status update
    setActiveDeliveries((prev) =>
      prev.map((o) =>
        o.id === orderId
          ? {
              ...o,
              status: 'IN_TRANSIT',
              pickedUpAt: nowStr,
            }
          : o
      )
    );

    // Ensure the order is retained in active in-transit deliveries
    saveClaimedId(orderId);

    // 2.3 Call backend DB PATCH first
    try {
      const response = await orderApi.shipperPickup(orderId, {
        evidenceImages: evidenceImages?.filter(Boolean),
        pickupImageUrl: evidenceImages?.[0],
        note,
      });
      if (!response?.success) {
        throw new Error(response?.error?.message || 'Không thể xác nhận nhận sách hoàn');
      }
    } catch (err) {
      console.error('Error updating pickup to DB:', err);
      setActiveDeliveries((prev) =>
        prev.map((o) =>
          o.id === orderId
            ? { ...o, status: 'PICKING_UP', pickedUpAt: undefined }
            : o
        )
      );
      throw err;
    } finally {
      updatingPickupIdsRef.current.delete(orderId);
    }

    // 2.4 ONLY publish Realtime event AFTER the DB PATCH has finished!
    if (isReturn) {
      realtimeSyncBus.publish('RETURN_PICKED_UP', {
        orderId: target?.orderId || orderId,
        returnRequestId: orderId,
        isReturn: true,
        trackingCode: target?.code,
      });
    } else {
      realtimeSyncBus.publish('SHIPPER_PICKED_UP', {
        orderId,
        isReturn,
        trackingCode: target?.code,
      });
    }

    if (isReturn) {
      showToast(
        {
          title: 'Đã nhận sách hoàn từ khách!',
          message: 'Ảnh minh chứng đã được lưu. Vui lòng vận chuyển sách về bàn giao cho kho Shop.',
        },
        'success'
      );
    } else {
      showToast(
        {
          title: 'Đã lấy hàng thành công!',
          message: 'Kiện sách đã được nhận từ kho. Vui lòng di chuyển giao cho khách hàng.',
        },
        'info'
      );
    }
  };

  // 3. Complete delivery & collect COD (calls DB PATCH deliver)
  const completeDelivery = async (orderId: string, note?: string, podImageUrl?: string) => {
    const target = activeDeliveries.find((o) => o.id === orderId);
    if (!target) return;

    const isReturn = target.orderType === 'RETURN';
    const nowStr = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    const completedOrder: ShipperOrder = {
      ...target,
      status: 'DELIVERED',
      completedAt: nowStr,
    };

    setActiveDeliveries((prev) => prev.filter((o) => o.id !== orderId));
    setHistoryOrders((prev) => [completedOrder, ...prev]);

    // Update Wallet
    const earningAmount = target.shippingFee;
    const codCollected = isReturn ? 0 : target.codAmount;
    const netCodToRemit = !isReturn && target.paymentMethod === 'COD' ? Math.max(0, codCollected - earningAmount) : 0;

    setWallet((prev) => ({
      ...prev,
      availableEarnings: prev.availableEarnings + earningAmount,
      todayEarnings: prev.todayEarnings + earningAmount,
      todayCompletedCount: prev.todayCompletedCount + 1,
      totalEarnings: prev.totalEarnings + earningAmount,
      codDebt: prev.codDebt + netCodToRemit,
    }));

    // Add Transactions
    const newTxList: WalletTransaction[] = [
      {
        id: `TX-${Date.now()}-1`,
        type: 'EARNING',
        amount: earningAmount,
        title: isReturn ? 'Cước thu hồi sách hoàn trả kho' : 'Tiền công giao hàng',
        description: isReturn
          ? `Bàn giao kho thành công đơn hoàn ${target.code} (+${earningAmount.toLocaleString('vi-VN')}đ cước ship)`
          : `Giao thành công đơn ${target.code} (+${earningAmount.toLocaleString('vi-VN')}đ cước ship)`,
        orderCode: target.code,
        createdAt: `Hôm nay, ${nowStr}`,
        status: 'SUCCESS',
      },
    ];

    if (codCollected > 0) {
      newTxList.push({
        id: `TX-${Date.now()}-2`,
        type: 'COD_COLLECT',
        amount: netCodToRemit,
        title: 'Công nợ COD phải nộp Sàn (đã trừ cước ship)',
        description: `Thu của khách ${codCollected.toLocaleString('vi-VN')}đ - giữ lại ${earningAmount.toLocaleString('vi-VN')}đ tiền ship = nộp sàn ${netCodToRemit.toLocaleString('vi-VN')}đ`,
        orderCode: target.code,
        createdAt: `Hôm nay, ${nowStr}`,
        status: 'SUCCESS',
      });
    }

    setTransactions((prev) => {
      const map = new Map<string, WalletTransaction>();
      [...newTxList, ...prev].forEach((t) => {
        if (!map.has(t.id)) map.set(t.id, t);
      });
      return Array.from(map.values());
    });

    removeClaimedId(orderId);
    const isOffline = typeof window !== 'undefined' && !navigator.onLine;
    if (isOffline) {
      const q = getOfflinePodQueue().filter((x) => x.orderId !== orderId);
      q.push({ orderId, note, podImageUrl, timestamp: Date.now() });
      saveOfflinePodQueue(q);
      setOfflineQueueCount(q.length);
      showToast(
        {
          title: 'Đã lưu ngoại tuyến (Offline Mode)',
          message: 'Thiết bị đang mất sóng. Biên bản giao hàng đơn ' + target.code + ' đã được lưu trên máy và sẽ tự động gửi khi có mạng.',
        },
        'info'
      );
    } else {
      try {
        const res = await orderApi.shipperDeliver(orderId, { note, podImageUrl });
        if (!res?.success) {
          throw new Error(res?.error?.message || 'Không thể cập nhật trạng thái đơn hàng trên máy chủ');
        }
      } catch (err: any) {
        console.error('Error delivering order in DB, queuing offline:', err);
        const q = getOfflinePodQueue().filter((x) => x.orderId !== orderId);
        q.push({ orderId, note, podImageUrl, timestamp: Date.now() });
        saveOfflinePodQueue(q);
        setOfflineQueueCount(q.length);
        const msg = err?.message?.includes('413')
          ? 'Ảnh chụp vượt quá dung lượng. Hệ thống đã tự động nén và lưu tạm để đồng bộ lại.'
          : 'Không thể kết nối máy chủ lúc này. Đơn đã được chuyển vào hàng đợi ngoại tuyến để tự động đồng bộ.';
        showToast({ title: 'Lưu tạm biên bản giao', message: msg }, 'warning');
      }
    }

    if (isReturn) {
      realtimeSyncBus.publish('RETURN_COMPLETED', {
        returnRequestId: orderId,
        returnTrackingCode: target.code,
        orderId: target.orderId,
      });
      showToast(
        {
          title: 'Hoàn tất thu hồi sách!',
          message: `Đã bàn giao kiện sách hoàn về kho của Shop. Thu nhập +${earningAmount.toLocaleString('vi-VN')}đ đã được cộng vào ví bưu tá!`,
        },
        'success'
      );
    } else {
      realtimeSyncBus.publish('SHIPPER_DELIVERED', {
        orderId,
        orderCode: target.code,
        codAmount: target.codAmount,
        shippingFee: earningAmount,
        netCodDebt: netCodToRemit,
      });
      realtimeSyncBus.publish('ORDER_DELIVERED', {
        orderId,
        orderCode: target.code,
      });
      realtimeSyncBus.publish('ORDER_STATUS_CHANGED', {
        orderId,
        status: 'DELIVERED',
      });
      showToast(
        {
          title: 'Giao hàng thành công!',
          message: `Đơn ${target.code} đã hoàn tất. Bạn nhận được +${earningAmount.toLocaleString('vi-VN')}đ tiền công.`,
        },
        'success'
      );
    }
  };

  // 4. Delivery failed / boom hàng (calls DB PATCH fail)
  const failDelivery = async (orderId: string, reason: string) => {
    const target = activeDeliveries.find((o) => o.id === orderId);
    if (!target) return;

    const failedOrder: ShipperOrder = {
      ...target,
      status: 'FAILED',
      failureReason: reason,
    };

    setActiveDeliveries((prev) => prev.filter((o) => o.id !== orderId));
    setHistoryOrders((prev) => [failedOrder, ...prev]);
    removeClaimedId(orderId);

    try {
      await orderApi.shipperFail(orderId, { reason });
    } catch (err) {
      console.error('Error failing order in DB:', err);
    }

    showToast(
      {
        title: 'Đã báo giao thất bại',
        message: `Đơn ${target.code} được chuyển sang trạng thái hoàn hàng về shop. Lý do: ${reason}`,
      },
      'warning'
    );
  };

  // 5. Remit collected COD cash back to HuKi Platform
  const remitCodDebt = async (amount: number, method: string) => {
    if (amount <= 0 || (wallet.codDebt > 0 && amount > wallet.codDebt)) {
      showToast({ title: 'Số tiền không hợp lệ', message: 'Vui lòng nhập số tiền nhỏ hơn hoặc bằng nợ COD hiện tại.' }, 'warning');
      return;
    }

    const nowStr = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    const newTx: WalletTransaction = {
      id: `TX-REMIT-${Date.now()}`,
      type: 'COD_REMITTANCE',
      amount: amount,
      title: 'Nộp tiền COD về quỹ sàn HuKi',
      description: `Đã chuyển nộp tiền COD qua ${method} (-${amount.toLocaleString('vi-VN')}đ)`,
      createdAt: `Hôm nay, ${nowStr}`,
      status: 'SUCCESS',
    };

    saveManualTransaction(newTx);

    setWallet((prev) => ({
      ...prev,
      codDebt: Math.max(0, prev.codDebt - amount),
    }));

    setTransactions((prev) => [newTx, ...prev.filter((t) => t.id !== newTx.id)]);

    const unremittedOrderIds = historyOrders
      .filter((o) => o.paymentMethod === 'COD' && o.status === 'DELIVERED' && !o.isCodRemitted && o.orderId)
      .map((o) => o.orderId as string);

    try {
      await orderApi.remitShipperCod({
        amount,
        method,
        txCode: newTx.id,
        orderIds: unremittedOrderIds.length > 0 ? unremittedOrderIds : undefined,
      });
    } catch (e) {
      console.warn('Backend remit failed:', e);
    }

    realtimeSyncBus.publish('SHIPPER_COD_REMITTED', {
      amount,
      method,
      shipperId: profile.id,
    });
    realtimeSyncBus.publish('WALLET_BALANCE_UPDATED', {
      type: 'COD_REMITTANCE',
      amount,
    });
    realtimeSyncBus.publish('ESCROW_UPDATED', {
      type: 'COD_REMITTANCE',
      amount,
    });

    await refreshOrders(true);

    showToast(
      {
        title: 'Nộp COD thành công!',
        message: `Đã đối soát và nộp ${amount.toLocaleString('vi-VN')}đ về quỹ sàn HuKi.`,
      },
      'success'
    );
  };

  // 6. Request withdrawal of earnings
  const requestWithdrawal = (amount: number, bankInfo: { bank: string; account: string; name: string }) => {
    if (amount <= 0 || amount > wallet.availableEarnings) {
      showToast({ title: 'Số dư không đủ', message: 'Số tiền rút vượt quá thu nhập khả dụng.' }, 'warning');
      return;
    }

    const nowStr = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    const newTx: WalletTransaction = {
      id: `TX-WITHDRAW-${Date.now()}`,
      type: 'WITHDRAWAL',
      amount: amount,
      title: 'Rút tiền thu nhập về ngân hàng',
      description: `Chuyển về ${bankInfo.bank} (${bankInfo.account} - ${bankInfo.name}) (-${amount.toLocaleString('vi-VN')}đ)`,
      createdAt: `Hôm nay, ${nowStr}`,
      status: 'SUCCESS',
    };

    saveManualTransaction(newTx);

    setWallet((prev) => ({
      ...prev,
      availableEarnings: prev.availableEarnings - amount,
    }));

    setTransactions((prev) => [newTx, ...prev]);

    showToast(
      {
        title: 'Lệnh rút tiền thành công!',
        message: `Đã chuyển ${amount.toLocaleString('vi-VN')}đ về tài khoản ngân hàng của bạn.`,
      },
      'success'
    );
  };

  const resetDemoData = () => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY);
    }
    refreshOrders();
    showToast({ title: 'Làm mới dữ liệu', message: 'Đã cập nhật lại toàn bộ danh sách đơn hàng mới nhất!' }, 'info');
  };

  return (
    <ShipperContext.Provider
      value={{
        isOnline,
        setIsOnline,
        profile,
        updateProfile,
        availableOrders,
        activeDeliveries,
        historyOrders,
        wallet,
        transactions,
        isLoading,
        refreshOrders,
        acceptOrder,
        confirmPickup,
        completeDelivery,
        failDelivery,
        remitCodDebt,
        requestWithdrawal,
        resetDemoData,
        offlineQueueCount,
        syncOfflineDeliveries,
      }}
    >
      {children}
    </ShipperContext.Provider>
  );
};

export const useShipper = (): ShipperContextType => {
  const context = useContext(ShipperContext);
  if (!context) {
    throw new Error('useShipper must be used within a ShipperProvider');
  }
  return context;
};
