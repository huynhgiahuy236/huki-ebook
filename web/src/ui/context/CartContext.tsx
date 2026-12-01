import React, { createContext, useContext, useEffect, useState, useMemo, useRef, useCallback } from 'react';
import { useToast } from './ToastContext';
import { useAuth } from './AuthContext';
import { cartApi, type CartItemFormat } from '../api/cartApi';
import { tokenStorage } from '../api/tokenStorage';
import { invalidateFlashSaleCache } from '../api/flashSaleApi';
import { useFlashSaleRealtimeSync } from '../hooks/useFlashSaleRealtimeSync';
import { realtimeSyncBus } from '../services/realtimeSyncBus';

const OFFICIAL_STORE_ID = '77777777-0000-4000-8000-000000000001';
const OFFICIAL_STORE_SEED_ALIASES = new Set([
  'huki-official',
  'default-store',
  'nha-sach-huki-official',
  '77777777-0000-4000-8000-000000000001',
  '88888888-0000-4000-8000-000000000001',
  '99999999-0000-4000-8000-000000000001',
]);

function canonicalizeCartStore(rawId?: string | null, rawName?: string | null): { storeId: string; storeName: string } {
  const id = String(rawId || '').trim();
  const lower = id.toLowerCase();
  const cleanName = String(rawName || '').trim();
  if (!id || OFFICIAL_STORE_SEED_ALIASES.has(lower)) {
    return {
      storeId: OFFICIAL_STORE_ID,
      storeName: cleanName && cleanName !== 'Gian Hàng HUKI' ? cleanName : 'Nhà Sách HuKi Official',
    };
  }
  return {
    storeId: id,
    storeName: cleanName && cleanName !== 'Gian Hàng HUKI' ? cleanName : 'Nhà Sách HuKi Official',
  };
}

export interface CartItem {
  id: string;
  bookId: string;
  title: string;
  slug?: string;
  author: string;
  publisher: string;
  storeName?: string;
  storeId: string;
  businessId?: string;
  format: string;
  apiFormat?: string;
  formatTag?: string;
  price: number;
  addedPrice?: number;
  originalPrice?: number;
  originalPriceEbook?: number;
  originalPricePaper?: number;
  priceEbook?: number;
  pricePaper?: number;
  quantity: number;
  checked: boolean;
  cover: string;
  type: 'physical' | 'ebook';
  isAvailable?: boolean;
  status?: string;
  availableStock?: number;
  hasEbook?: boolean;
  hasPaper?: boolean;
  stock?: number;
  priceChange?: string | null;
  priceChangeMessage?: string | null;
  stockWarning?: string | null;
}

export interface StoreGroup {
  id: string;
  name: string;
  badge: string;
  tag: string;
  tagBg: string;
  items: CartItem[];
  subtotal: number;
}

export interface CartContextType {
  cartItems: CartItem[];
  availableItems: CartItem[];
  unavailableItems: CartItem[];
  storeGroups: StoreGroup[];
  checkedItems: CartItem[];
  checkedItemsCount: number;
  checkedSubtotal: number;
  totalItemsCount: number;
  allChecked: boolean;
  hasPhysicalItems: boolean;
  hasEbookItems: boolean;
  isLoading: boolean;
  addItem: (itemOrBook: any, format?: string, quantity?: number) => Promise<void>;
  addToCart: (itemOrBook: any, format?: string, quantity?: number) => Promise<void>;
  removeFromCart: (id: string) => Promise<void>;
  updateQuantity: (id: string, delta: number) => Promise<void>;
  changeItemFormat: (id: string, newFormat: 'PHYSICAL' | 'DIGITAL' | 'BOTH') => Promise<void>;
  toggleCheckItem: (id: string) => void;
  toggleStoreCheck: (storeId: string, isChecked: boolean) => void;
  selectStoreExclusive: (storeId: string, targetItemId?: string) => void;
  toggleAll: (isChecked: boolean) => void;
  clearCart: () => Promise<void>;
  clearUnavailableItems: () => Promise<void>;
  fetchServerCart: () => Promise<void>;
}

const CartContext = createContext<CartContextType | null>(null);

const STORAGE_KEY_GUEST = 'huki.cart.guest_items';
const STORAGE_KEY_LEGACY = 'huki.cart.items';

export const CartProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { showToast } = useToast();
  const { user, isLoggedIn } = useAuth();

  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const cartMutationSeqRef = useRef(0);

  useEffect(() => {
    try {
      if (typeof window !== 'undefined') {
        const hasTokens = Boolean(tokenStorage.getTokens()?.accessToken);
        const cachedUser = hasTokens ? tokenStorage.getUserSession() : null;
        const storageKey = cachedUser?.id ? `huki.cart.user_${cachedUser.id}` : null;
        const saved = storageKey
          ? window.localStorage.getItem(storageKey)
          : window.localStorage.getItem(STORAGE_KEY_GUEST) || window.localStorage.getItem(STORAGE_KEY_LEGACY);
        if (saved) {
          setCartItems(JSON.parse(saved));
        }
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleStorage = (e: StorageEvent) => {
      if (!e.key) return;
      const expectedKey = isLoggedIn && user?.id ? `huki.cart.user_${user.id}` : STORAGE_KEY_GUEST;
      if (e.key !== expectedKey && (!isLoggedIn && e.key !== STORAGE_KEY_LEGACY)) {
        return;
      }
      try {
        const parsed = e.newValue ? JSON.parse(e.newValue) : [];
        if (Array.isArray(parsed)) {
          setCartItems(parsed);
        }
      } catch {
        // ignore malformed storage payload
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [isLoggedIn, user?.id]);

  const [isLoading, setIsLoading] = useState(false);
  const prevLoggedInRef = useRef(isLoggedIn);
  const isSyncingRef = useRef(false);

  // Helper to persist cart items (handles both guest and logged-in user)
  const persistCart = useCallback(
    (items: CartItem[], targetUser = user) => {
      if (typeof window === 'undefined') return;
      try {
        if (targetUser && targetUser.id) {
          window.localStorage.setItem(`huki.cart.user_${targetUser.id}`, JSON.stringify(items));
        } else {
          window.localStorage.setItem(STORAGE_KEY_GUEST, JSON.stringify(items));
          window.localStorage.setItem(STORAGE_KEY_LEGACY, JSON.stringify(items));
        }
      } catch {
        // Ignore storage errors
      }
    },
    [user]
  );

  // Transform backend CartResponse item into frontend cart item
  const mapServerItemToLocal = useCallback((serverItem: any, existingLocalItems: CartItem[] = []): CartItem => {
    const existing = existingLocalItems.find(
      (i) =>
        i.id === serverItem.id ||
        (i.bookId === serverItem.bookId &&
          (i.apiFormat === serverItem.format || i.format === serverItem.format))
    );

    const fmtStr = String(serverItem.format || '').toUpperCase();
    const isCombo = fmtStr === 'BOTH';
    const isPhysical = fmtStr === 'PHYSICAL' || isCombo;
    const isEbook = fmtStr === 'DIGITAL';

    const isAvailable = serverItem.isAvailable !== false && serverItem.status !== 'OUT_OF_STOCK';

    // Resolve store ID strictly from server book metadata & coalesce canonical official aliases (BUG-050)
    const rawResolvedStoreId =
      (serverItem.book?.storeId && serverItem.book.storeId !== 'huki-official' && serverItem.book.storeId) ||
      (serverItem.book?.businessId && serverItem.book.businessId !== 'huki-official' && serverItem.book.businessId) ||
      (serverItem.storeId && serverItem.storeId !== 'huki-official' && serverItem.storeId) ||
      (serverItem.businessId && serverItem.businessId !== 'huki-official' && serverItem.businessId) ||
      (existing?.storeId && existing.storeId !== 'huki-official' && existing.storeId) ||
      serverItem.book?.storeId ||
      'huki-official';

    const rawResolvedStoreName =
      serverItem.book?.storeName ||
      serverItem.storeName ||
      serverItem.book?.store?.name ||
      serverItem.book?.business?.displayName ||
      serverItem.book?.business?.name ||
      (existing?.storeName && existing.storeName !== 'Gian Hàng HUKI' ? existing.storeName : '') ||
      'Nhà Sách HuKi Official';

    const canonicalStore = canonicalizeCartStore(rawResolvedStoreId, rawResolvedStoreName);
    const resolvedStoreId = canonicalStore.storeId;
    const resolvedBusinessId = canonicalStore.storeId;
    const resolvedStoreName = canonicalStore.storeName;

    // Separate publisher metadata from authoritative store name
    const resolvedPublisher =
      (serverItem.book?.publisher && serverItem.book.publisher !== 'Gian Hàng HUKI' && serverItem.book.publisher) ||
      (existing?.publisher && existing.publisher !== 'Gian Hàng HUKI' && existing.publisher) ||
      'Nhà xuất bản HUKI';

    return {
      id: serverItem.id,
      bookId: serverItem.bookId,
      title: serverItem.book?.title || existing?.title || 'Ấn phẩm HUKI',
      slug: serverItem.book?.slug || existing?.slug || serverItem.bookId,
      author: serverItem.book?.author || existing?.author || 'Đang cập nhật',
      publisher: resolvedPublisher,
      storeName: resolvedStoreName,
      storeId: resolvedStoreId,
      businessId: resolvedBusinessId,
      format: isCombo ? 'Combo Giấy + Ebook' : isPhysical ? 'Sách giấy' : isEbook ? 'Ebook Số' : existing?.format || 'Sách giấy',
      apiFormat: serverItem.format,
      formatTag: isCombo ? 'Sách Giấy + Ebook trọn đời' : isPhysical ? 'Bìa mềm cao cấp' : 'Ebook DRM Bản quyền',
      price: Number(serverItem.unitPrice || existing?.price || 0),
      addedPrice: Number(serverItem.addedPrice || existing?.addedPrice || serverItem.unitPrice || 0),
      originalPrice: Number(serverItem.originalPrice || existing?.originalPrice || serverItem.addedPrice || serverItem.unitPrice || 0),
      quantity: serverItem.quantity,
      checked: isAvailable ? (existing ? existing.checked : true) : false,
      cover: serverItem.book?.coverUrl || existing?.cover || '/banners/hero-library.jpg',
      type: isPhysical ? 'physical' : 'ebook',
      isAvailable,
      status: serverItem.status || (isAvailable ? 'AVAILABLE' : 'OUT_OF_STOCK'),
      availableStock: serverItem.availableStock ?? (isAvailable ? 99 : 0),
      priceChange: serverItem.priceChange || null,
      priceChangeMessage: serverItem.priceChangeMessage || null,
      stockWarning: serverItem.stockWarning || null,
    };
  }, []);

  const cartItemsRef = useRef<CartItem[]>([]);
  useEffect(() => {
    cartItemsRef.current = cartItems;
  }, [cartItems]);

  // Fetch cart from server for logged-in user (DB is Single Source of Truth)
  const fetchServerCart = useCallback(async () => {
    if (!isLoggedIn || !user?.id) return;
    const requestSeq = cartMutationSeqRef.current;
    setIsLoading(true);
    try {
      const currentItems = cartItemsRef.current;
      let fallbackCheckedItems: CartItem[] = currentItems;
      if (fallbackCheckedItems.length === 0) {
        try {
          const saved = window.localStorage.getItem(`huki.cart.user_${user.id}`);
          if (saved) fallbackCheckedItems = JSON.parse(saved);
        } catch {
          fallbackCheckedItems = [];
        }
      }

      const res = await cartApi.getCart();
      if (requestSeq !== cartMutationSeqRef.current) {
        return;
      }
      if (res.success && res.data?.items) {
        const mapped = res.data.items.map((serverItem: any) =>
          mapServerItemToLocal(serverItem, fallbackCheckedItems)
        );
        setCartItems(mapped);
        persistCart(mapped, user);

        // Notify user if any stock adjusted
        const stockAdjustedItems = mapped.filter((i) => i.stockWarning);
        if (stockAdjustedItems.length > 0) {
          stockAdjustedItems.forEach((item) => {
            showToast(
              {
                title: 'Tự động điều chỉnh số lượng',
                message: item.stockWarning || '',
              },
              'warning'
            );
          });
        }
      }
    } catch {
      // Keep current in-memory state if API call fails transiently instead of overwriting with stale cache
    } finally {
      setIsLoading(false);
    }
  }, [isLoggedIn, user, mapServerItemToLocal, persistCart, showToast]);

  const cartBookIds = useMemo(
    () => cartItems.map((i) => String(i.bookId || i.id || '')).filter(Boolean),
    [cartItems]
  );

  useFlashSaleRealtimeSync({
    enabled: isLoggedIn && cartBookIds.length > 0,
    bookIds: cartBookIds,
    onUpdate: () => {
      invalidateFlashSaleCache();
      fetchServerCart();
    },
  });

  useEffect(() => {
    const unsubscribe = realtimeSyncBus.subscribe((message) => {
      if (message.type !== 'BOOK_UPDATED') return;
      const payload = message.payload as any;
      const changedBookId = String(payload?.bookId || '');
      if (changedBookId && cartBookIds.includes(changedBookId)) {
        invalidateFlashSaleCache();
        fetchServerCart();
      }
    });
    return unsubscribe;
  }, [cartBookIds, fetchServerCart]);

  // Sync Guest Cart to Server on Login (One-shot merge)
  useEffect(() => {
    const syncGuestCartOnLogin = async () => {
      if (isLoggedIn && !prevLoggedInRef.current && user?.id && !isSyncingRef.current) {
        isSyncingRef.current = true;
        try {
          // Read guest cart
          let guestItems: any[] = [];
          try {
            const raw = window.localStorage.getItem(STORAGE_KEY_GUEST) || window.localStorage.getItem(STORAGE_KEY_LEGACY);
            if (raw) guestItems = JSON.parse(raw);
          } catch {
            guestItems = [];
          }

          if (guestItems.length > 0) {
            // Prepare payload for merge
            const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
            const payloadItems = guestItems
              .filter((item) => {
                const idCand = item.bookId || item.id;
                return typeof idCand === 'string' && UUID_REGEX.test(idCand);
              })
              .map((item) => {
                const upper = String(item.apiFormat || item.format || (item.type === 'ebook' ? 'DIGITAL' : 'PHYSICAL')).toUpperCase();
                const mappedFmt: CartItemFormat =
                  upper === 'BOTH' || upper.includes('COMBO') || upper.includes('HYBRID')
                    ? 'BOTH'
                    : upper === 'DIGITAL' || (upper.includes('EBOOK') && !upper.includes('GIẤY'))
                      ? 'DIGITAL'
                      : 'PHYSICAL';
                return {
                  bookId: item.bookId || item.id,
                  format: mappedFmt,
                  quantity: item.quantity || 1,
                };
              });

            if (payloadItems.length > 0) {
              cartMutationSeqRef.current += 1;
              const res = await cartApi.mergeCart(payloadItems);
              if (res.success && res.data?.items) {
                const mapped = res.data.items.map((serverItem: any) => mapServerItemToLocal(serverItem, guestItems));
                setCartItems(mapped);
                persistCart(mapped, user);

                // Clear guest storage after successful merge
                try {
                  window.localStorage.removeItem(STORAGE_KEY_GUEST);
                  window.localStorage.removeItem(STORAGE_KEY_LEGACY);
                } catch {
                  // Ignore
                }

                showToast(
                  {
                    title: 'Đồng bộ giỏ hàng',
                    message: `Đã tự động gộp ${payloadItems.length} ấn phẩm từ phiên khách vào tài khoản của bạn.`,
                  },
                  'success'
                );
                return;
              } else {
                // Keep guest storage intact if merge failed transiently, and load server cart below
                await fetchServerCart();
                return;
              }
            } else {
              try {
                window.localStorage.removeItem(STORAGE_KEY_GUEST);
                window.localStorage.removeItem(STORAGE_KEY_LEGACY);
              } catch {}
            }
          }

          // If no guest items, load server cart directly
          await fetchServerCart();
        } catch {
          await fetchServerCart();
        } finally {
          isSyncingRef.current = false;
        }
      } else if (!isLoggedIn && prevLoggedInRef.current) {
        // User logged out -> switch back to guest cart
        try {
          const raw = window.localStorage.getItem(STORAGE_KEY_GUEST) || window.localStorage.getItem(STORAGE_KEY_LEGACY);
          setCartItems(raw ? JSON.parse(raw) : []);
        } catch {
          setCartItems([]);
        }
      }
      prevLoggedInRef.current = isLoggedIn;
    };

    syncGuestCartOnLogin();
  }, [isLoggedIn, user, fetchServerCart, mapServerItemToLocal, persistCart, showToast]);

  // Initial fetch for logged-in user on mount
  useEffect(() => {
    if (isLoggedIn && user?.id) {
      fetchServerCart();
    }
  }, [isLoggedIn, user?.id, fetchServerCart]);

  // Add Item to Cart
  const addItem = useCallback(
    async (itemOrBook: any, format = 'paper') => {
      const role = String(user?.role || '').toUpperCase();
      if (isLoggedIn && (role === 'BUSINESS' || role === 'BUSINESS_STAFF' || role === 'SELLER')) {
        showToast(
          {
            title: 'Không thể thêm vào giỏ hàng',
            message: 'Tài khoản Người bán (Seller) không hỗ trợ mua hàng. Vui lòng sử dụng tài khoản Độc giả.',
          },
          'warning'
        );
        return;
      }
      let newItem: CartItem | null = null;
      let apiFormat = 'PHYSICAL';
      let bookId = '';

      if (itemOrBook && typeof itemOrBook === 'object' && itemOrBook.title && itemOrBook.price) {
        const fmtStr = String(itemOrBook.format || '').toLowerCase();
        const typeStr = String(itemOrBook.type || '').toLowerCase();
        const argFmt = String(format || '').toLowerCase();

        const isCombo =
          typeStr === 'hybrid' ||
          typeStr === 'combo' ||
          typeStr === 'both' ||
          argFmt === 'combo' ||
          argFmt === 'hybrid' ||
          argFmt === 'both' ||
          fmtStr === 'both' ||
          fmtStr.includes('combo') ||
          fmtStr.includes('hybrid');

        const isEbook =
          !isCombo &&
          (typeStr === 'ebook' ||
            typeStr === 'digital' ||
            argFmt === 'ebook' ||
            argFmt === 'digital' ||
            fmtStr === 'digital' ||
            fmtStr.includes('ebook') ||
            fmtStr.includes('số') ||
            fmtStr.includes('drm'));

        const isPhysical =
          !isEbook &&
          (typeStr === 'physical' ||
            argFmt === 'paper' ||
            argFmt === 'physical' ||
            Boolean(isCombo) ||
            fmtStr.includes('giấy') ||
            fmtStr.includes('in') ||
            fmtStr === 'physical');

        apiFormat = isCombo ? 'BOTH' : isPhysical ? 'PHYSICAL' : 'DIGITAL';
        bookId = itemOrBook.bookId || itemOrBook.id;

        const resolvedStoreId =
          (itemOrBook.storeId && itemOrBook.storeId !== 'huki-official' && itemOrBook.storeId) ||
          (itemOrBook.businessId && itemOrBook.businessId !== 'huki-official' && itemOrBook.businessId) ||
          (itemOrBook.book?.storeId && itemOrBook.book.storeId !== 'huki-official' && itemOrBook.book.storeId) ||
          (itemOrBook.book?.businessId && itemOrBook.book.businessId !== 'huki-official' && itemOrBook.book.businessId) ||
          (itemOrBook as any).store?.id ||
          (itemOrBook as any).business?.id ||
          itemOrBook.storeId ||
          'huki-official';

        const resolvedBusinessId =
          (itemOrBook.businessId && itemOrBook.businessId !== 'huki-official' && itemOrBook.businessId) ||
          (itemOrBook.storeId && itemOrBook.storeId !== 'huki-official' && itemOrBook.storeId) ||
          (itemOrBook.book?.businessId && itemOrBook.book.businessId !== 'huki-official' && itemOrBook.book.businessId) ||
          (itemOrBook.book?.storeId && itemOrBook.book.storeId !== 'huki-official' && itemOrBook.book.storeId) ||
          (itemOrBook as any).business?.id ||
          resolvedStoreId;

        const resolvedPublisher =
          (itemOrBook.publisher && itemOrBook.publisher !== 'Gian Hàng HUKI' && itemOrBook.publisher) ||
          itemOrBook.book?.publisher ||
          'Nhà xuất bản HUKI';

        const resolvedStoreName =
          itemOrBook.storeName ||
          itemOrBook.book?.storeName ||
          (itemOrBook as any).store?.name ||
          itemOrBook.book?.store?.name ||
          itemOrBook.business?.displayName ||
          itemOrBook.business?.name ||
          'Nhà Sách HuKi Official';

        newItem = {
          id: itemOrBook.id || `item-${Date.now()}`,
          bookId: bookId,
          title: itemOrBook.title,
          slug: itemOrBook.slug || bookId,
          author: itemOrBook.author || 'Đang cập nhật',
          publisher: resolvedPublisher,
          storeName: resolvedStoreName,
          storeId: resolvedStoreId,
          businessId: resolvedBusinessId,
          format: itemOrBook.format || (isCombo ? 'Combo Hybrid' : isPhysical ? 'Sách giấy' : 'Ebook Số'),
          apiFormat,
          formatTag:
            itemOrBook.formatTag ||
            (isCombo
              ? 'Sách Giấy + Ebook trọn đời'
              : isPhysical
                ? 'Bìa mềm cao cấp'
                : 'Ebook DRM Bản quyền'),
          price: Number(itemOrBook.price),
          addedPrice: Number(itemOrBook.price),
          originalPrice: Number(itemOrBook.originalPrice || itemOrBook.price),
          quantity: itemOrBook.quantity || 1,
          checked: true,
          cover: itemOrBook.cover || itemOrBook.image || '/banners/hero-library.jpg',
          type: isPhysical ? 'physical' : 'ebook',
          isAvailable: true,
          status: 'AVAILABLE',
          availableStock: 99,
        };
      } else {
        const book = itemOrBook;
        const isCombo = format === 'combo' || format === 'hybrid' || format === 'both';
        const isEbook = !isCombo && format === 'ebook';
        const isPhysical = !isEbook;
        apiFormat = isCombo ? 'BOTH' : isPhysical ? 'PHYSICAL' : 'DIGITAL';
        bookId = book.id;

        const price = isEbook ? (book.priceEbook || book.price) : (isCombo ? book.priceCombo : (book.pricePaper || book.price));
        const formatName = isEbook ? 'Ebook Số' : (isCombo ? 'Combo Hybrid' : 'Sách giấy');

        const resolvedStoreId =
          (book.storeId && book.storeId !== 'huki-official' && book.storeId) ||
          (book.businessId && book.businessId !== 'huki-official' && book.businessId) ||
          (book.book?.storeId && book.book.storeId !== 'huki-official' && book.book.storeId) ||
          (book.book?.businessId && book.book.businessId !== 'huki-official' && book.book.businessId) ||
          (book as any).store?.id ||
          (book as any).business?.id ||
          book.storeId ||
          'huki-official';

        const resolvedBusinessId =
          (book.businessId && book.businessId !== 'huki-official' && book.businessId) ||
          (book.storeId && book.storeId !== 'huki-official' && book.storeId) ||
          (book.book?.businessId && book.book.businessId !== 'huki-official' && book.book.businessId) ||
          (book.book?.storeId && book.book.storeId !== 'huki-official' && book.book.storeId) ||
          (book as any).business?.id ||
          resolvedStoreId;

        const resolvedPublisher =
          (book.publisher && book.publisher !== 'Gian Hàng HUKI' && book.publisher) ||
          'Nhà xuất bản HUKI';

        const resolvedStoreName =
          (book as any).storeName ||
          (book as any).store?.name ||
          book.business?.displayName ||
          book.business?.name ||
          'Nhà Sách HuKi Official';

        newItem = {
          id: `${book.id}-${format}-${Date.now()}`,
          bookId: book.id,
          title: book.title,
          slug: book.slug || book.id,
          author: book.author || 'Tác giả',
          publisher: resolvedPublisher,
          storeName: resolvedStoreName,
          storeId: resolvedStoreId,
          businessId: resolvedBusinessId,
          format: formatName,
          apiFormat,
          formatTag: isEbook ? 'Ebook DRM Bản quyền' : (isCombo ? 'Sách Giấy + Ebook trọn đời' : 'Bìa mềm cao cấp'),
          price: Number(price || 79000),
          addedPrice: Number(price || 79000),
          originalPrice: Number(isEbook ? (book.originalPriceEbook || price || 79000) : (book.originalPricePaper || price || 79000)),
          quantity: 1,
          checked: true,
          cover: book.cover || book.coverUrl || '/banners/hero-library.jpg',
          type: isEbook ? 'ebook' : 'physical',
          isAvailable: true,
          status: 'AVAILABLE',
          availableStock: 99,
        };
      }

      const isUUID = typeof bookId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bookId);

      if (isLoggedIn && isUUID) {
        cartMutationSeqRef.current += 1;
        try {
          const res = await cartApi.addToCart({
            bookId,
            format: apiFormat as any,
            quantity: newItem.quantity,
          });

          if (res.success && res.data?.items) {
            setCartItems((prev) => {
              const updated = res.data!.items.map((srvItem: any) => mapServerItemToLocal(srvItem, prev));
              persistCart(updated, user);
              return updated;
            });
            showToast(
              {
                title: 'Đã thêm vào giỏ hàng',
                message: `Ấn phẩm "${newItem.title}" đã được thêm vào giỏ của bạn.`,
              },
              'success'
            );
            return;
          }

          const apiErrMsg =
            (res.error as any)?.message ||
            (res as any)?.message ||
            'Không thể thêm sản phẩm vào giỏ hàng.';
          showToast(
            {
              title: 'Không thể thêm vào giỏ hàng',
              message: Array.isArray(apiErrMsg) ? apiErrMsg.join(', ') : apiErrMsg,
            },
            'error'
          );
          return;
        } catch (err: any) {
          const rawMsg = err?.response?.data?.message || err?.message;
          const errMsg = Array.isArray(rawMsg)
            ? rawMsg.join(', ')
            : rawMsg || 'Không thể thêm sản phẩm vào giỏ hàng.';
          showToast(
            {
              title: 'Không thể thêm vào giỏ hàng',
              message: errMsg,
            },
            'error'
          );
          return;
        }
      }

      // Local / Guest update
      const isSingleUnitFormat = apiFormat === 'DIGITAL' || apiFormat === 'BOTH';
      const existingGuestItem = cartItemsRef.current.find(
        (i) => i.id === newItem!.id || (i.bookId === newItem!.bookId && i.format === newItem!.format)
      );
      if (existingGuestItem && isSingleUnitFormat) {
        showToast(
          {
            title: 'Đã có trong giỏ hàng',
            message: 'Ebook và Combo bản quyền chỉ giới hạn số lượng 1 trong giỏ hàng.',
          },
          'warning'
        );
        return;
      }

      setCartItems((prev) => {
        const existingIdx = prev.findIndex(
          (i) => i.id === newItem!.id || (i.bookId === newItem!.bookId && i.format === newItem!.format)
        );
        let nextState: CartItem[];
        if (existingIdx >= 0) {
          nextState = [...prev];
          nextState[existingIdx] = {
            ...nextState[existingIdx],
            quantity: isSingleUnitFormat ? 1 : nextState[existingIdx].quantity + newItem!.quantity,
            checked: true,
          };
        } else {
          nextState = [...prev, isSingleUnitFormat ? { ...newItem!, quantity: 1 } : newItem!];
        }
        persistCart(nextState, user);
        return nextState;
      });

      showToast(
        {
          title: 'Đã thêm vào giỏ hàng',
          message: `Ấn phẩm "${newItem.title}" đã được thêm vào giỏ của bạn.`,
        },
        'success'
      );
    },
    [isLoggedIn, user, mapServerItemToLocal, persistCart, showToast]
  );

  const addToCart = addItem;

  // Remove item from cart
  const removeFromCart = useCallback(
    async (id: string) => {
      const itemToRemove = cartItems.find((i) => i.id === id);

      if (isLoggedIn && id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        cartMutationSeqRef.current += 1;
        try {
          const res = await cartApi.removeCartItem(id);
          if (res.success && res.data?.items) {
            setCartItems((prev) => {
              const nextState = res.data!.items.map((srvItem: any) => mapServerItemToLocal(srvItem, prev));
              persistCart(nextState, user);
              return nextState;
            });
            showToast(
              {
                title: 'Đã xóa ấn phẩm',
                message: itemToRemove ? `Đã xóa "${itemToRemove.title}" khỏi giỏ hàng.` : 'Đã xóa ấn phẩm khỏi giỏ hàng.',
              },
              'info'
            );
            return;
          }
          if (!res.success) {
            const errMsg = (res.error as any)?.message || 'Không thể xóa sản phẩm khỏi giỏ hàng.';
            showToast({ title: 'Lỗi giỏ hàng', message: errMsg }, 'error');
            await fetchServerCart();
            return;
          }
        } catch {
          showToast({ title: 'Lỗi giỏ hàng', message: 'Không thể xóa sản phẩm khỏi giỏ hàng.' }, 'error');
          await fetchServerCart();
          return;
        }
      }

      setCartItems((prev) => {
        const nextState = prev.filter((item) => item.id !== id);
        persistCart(nextState, user);
        return nextState;
      });

      showToast(
        {
          title: 'Đã xóa ấn phẩm',
          message: itemToRemove ? `Đã xóa "${itemToRemove.title}" khỏi giỏ hàng.` : 'Đã xóa ấn phẩm khỏi giỏ hàng.',
        },
        'info'
      );
    },
    [cartItems, isLoggedIn, user, mapServerItemToLocal, persistCart, showToast, fetchServerCart]
  );

  // Clear all unavailable/out-of-stock items
  const clearUnavailableItems = useCallback(async () => {
    const unavItems = cartItems.filter((i) => i.isAvailable === false);
    for (const item of unavItems) {
      if (isLoggedIn && item.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item.id)) {
        try {
          await cartApi.removeCartItem(item.id);
        } catch {
          // ignore
        }
      }
    }

    setCartItems((prev) => {
      const nextState = prev.filter((item) => item.isAvailable !== false);
      persistCart(nextState, user);
      return nextState;
    });

    showToast(
      {
        title: 'Đã dọn dẹp',
        message: 'Đã xóa toàn bộ sản phẩm không khả dụng khỏi giỏ hàng.',
      },
      'success'
    );
  }, [cartItems, isLoggedIn, user, persistCart, showToast]);

  // Update quantity of an item
  const updateQuantity = useCallback(
    async (id: string, delta: number) => {
      const targetItem = cartItems.find((i) => i.id === id);
      if (!targetItem) return;

      const rawFmt = String(targetItem.apiFormat || targetItem.format || '').toUpperCase();
      const isSingleUnitFormat =
        targetItem.type === 'ebook' ||
        rawFmt === 'DIGITAL' ||
        rawFmt === 'BOTH' ||
        rawFmt.includes('COMBO') ||
        rawFmt.includes('HYBRID');
      if (isSingleUnitFormat) {
        if (delta > 0) {
          showToast(
            {
              title: 'Giới hạn số lượng',
              message: 'Ebook và Combo bản quyền chỉ cho phép số lượng 1 trong giỏ hàng.',
            },
            'warning'
          );
        }
        return;
      }

      const maxLimit = targetItem.availableStock || 99;
      const newQty = Math.max(1, Math.min(maxLimit, targetItem.quantity + delta));
      if (newQty === targetItem.quantity) return;

      if (isLoggedIn && id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        cartMutationSeqRef.current += 1;
        try {
          const res = await cartApi.updateCartItem(id, newQty);
          if (res.success && res.data?.items) {
            setCartItems((prev) => {
              const nextState = res.data!.items.map((srvItem: any) => mapServerItemToLocal(srvItem, prev));
              persistCart(nextState, user);
              return nextState;
            });
            return;
          }
          if (!res.success) {
            const errMsg = (res.error as any)?.message || 'Không thể cập nhật số lượng trong giỏ hàng.';
            showToast({ title: 'Không thể cập nhật số lượng', message: errMsg }, 'warning');
            await fetchServerCart();
            return;
          }
        } catch {
          showToast({ title: 'Không thể cập nhật số lượng', message: 'Không thể cập nhật số lượng trong giỏ hàng.' }, 'error');
          await fetchServerCart();
          return;
        }
      }

      setCartItems((prev) => {
        const nextState = prev.map((item) => {
          if (item.id === id) {
            return { ...item, quantity: newQty };
          }
          return item;
        });
        persistCart(nextState, user);
        return nextState;
      });
    },
    [cartItems, isLoggedIn, user, mapServerItemToLocal, persistCart, showToast, fetchServerCart]
  );

  // Switch item format (Sách giấy / Ebook / Combo) in-place with server price sync
  const changeItemFormat = useCallback(
    async (id: string, newFormat: 'PHYSICAL' | 'DIGITAL' | 'BOTH') => {
      const targetItem = cartItems.find((i) => i.id === id);
      if (!targetItem) return;

      const formatLabel =
        newFormat === 'DIGITAL' ? 'Ebook' : newFormat === 'BOTH' ? 'Combo Giấy + Ebook' : 'Sách giấy';
      const newType: 'physical' | 'ebook' =
        newFormat === 'DIGITAL' ? 'ebook' : 'physical';

      if (isLoggedIn && targetItem.bookId) {
        cartMutationSeqRef.current += 1;
        try {
          if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
            await cartApi.removeCartItem(id);
          }
          const res = await cartApi.addToCart({
            bookId: targetItem.bookId,
            format: newFormat,
            quantity: targetItem.quantity,
          });
          if (res.success && res.data?.items) {
            setCartItems((prev) => {
              const oldIndex = prev.findIndex((i) => i.id === id);
              const mapped = res.data!.items.map((srvItem: any) => mapServerItemToLocal(srvItem, prev));
              if (oldIndex >= 0) {
                const newItemIndex = mapped.findIndex(
                  (m: any) => m.bookId === targetItem.bookId && m.id !== id
                );
                if (newItemIndex >= 0) {
                  const [moved] = mapped.splice(newItemIndex, 1);
                  moved.storeId = targetItem.storeId;
                  moved.storeName = targetItem.storeName;
                  moved.checked = targetItem.checked;
                  mapped.splice(Math.min(oldIndex, mapped.length), 0, moved);
                }
              }
              persistCart(mapped, user);
              return mapped;
            });
            showToast({ title: 'Đã đổi định dạng', message: `Đã chuyển sang ${formatLabel}.` }, 'success');
            return;
          }
        } catch (err: any) {
          const rawMsg = err?.response?.data?.message || err?.message;
          const errMsg = Array.isArray(rawMsg) ? rawMsg.join(', ') : rawMsg || 'Không thể đổi định dạng sách.';
          showToast({ title: 'Không thể đổi định dạng', message: errMsg }, 'error');
          await fetchServerCart();
          return;
        }
      }

      setCartItems((prev) => {
        const nextState = prev.map((item) => {
          if (item.id !== id) return item;
          return {
            ...item,
            format: formatLabel,
            type: newType,
          };
        });
        persistCart(nextState, user);
        return nextState;
      });
    },
    [cartItems, isLoggedIn, user, persistCart, showToast, fetchServerCart]
  );

  // Toggle item selection (rejects unavailable items)
  const toggleCheckItem = useCallback(
    (id: string) => {
      const target = cartItems.find((i) => i.id === id);
      if (target && target.isAvailable === false) {
        showToast(
          {
            title: 'Sản phẩm hết hàng',
            message: 'Ấn phẩm này hiện đang tạm hết hàng, không thể chọn để thanh toán!',
          },
          'warning'
        );
        return;
      }

      setCartItems((prev) => {
        const nextState = prev.map((item) => {
          if (item.id === id) {
            return { ...item, checked: !item.checked };
          }
          return item;
        });
        persistCart(nextState, user);
        return nextState;
      });
    },
    [cartItems, user, persistCart, showToast]
  );

  // Toggle all available items in a store (matching canonical store ID - BUG-050)
  const toggleStoreCheck = useCallback(
    (storeId: string, isChecked: boolean) => {
      const targetCanonicalId = canonicalizeCartStore(storeId).storeId;
      setCartItems((prev) => {
        const nextState = prev.map((item) => {
          const itemCanonicalId = canonicalizeCartStore(item.storeId || item.businessId, item.storeName).storeId;
          if (itemCanonicalId === targetCanonicalId && item.isAvailable !== false) {
            return { ...item, checked: isChecked };
          }
          return item;
        });
        persistCart(nextState, user);
        return nextState;
      });
    },
    [user, persistCart]
  );

  // Chọn duy nhất 1 store (Bỏ chọn toàn bộ sản phẩm của các store khác khi bấm Mua Ngay)
  const selectStoreExclusive = useCallback(
    (storeId: string, targetItemId?: string) => {
      const targetCanonicalId = canonicalizeCartStore(storeId).storeId;
      setCartItems((prev) => {
        const nextState = prev.map((item) => {
          const itemCanonicalId = canonicalizeCartStore(item.storeId || item.businessId, item.storeName).storeId;
          if (itemCanonicalId === targetCanonicalId && item.isAvailable !== false) {
            if (targetItemId) {
              return { ...item, checked: item.id === targetItemId || item.bookId === targetItemId };
            }
            return { ...item, checked: true };
          }
          return { ...item, checked: false };
        });
        persistCart(nextState, user);
        return nextState;
      });
    },
    [user, persistCart]
  );

  // Toggle all available items
  const toggleAll = useCallback(
    (isChecked: boolean) => {
      setCartItems((prev) => {
        const nextState = prev.map((item) => {
          if (item.isAvailable !== false) {
            return { ...item, checked: isChecked };
          }
          return { ...item, checked: false };
        });
        persistCart(nextState, user);
        return nextState;
      });
    },
    [user, persistCart]
  );

  // Clear entire cart
  const clearCart = useCallback(async () => {
    if (isLoggedIn) {
      cartMutationSeqRef.current += 1;
      try {
        await cartApi.clearCart();
      } catch {
        // Continue
      }
    }

    setCartItems([]);
    persistCart([], user);
    showToast(
      {
        title: 'Giỏ hàng',
        message: 'Đã xóa toàn bộ ấn phẩm trong giỏ hàng.',
      },
      'info'
    );
  }, [isLoggedIn, user, persistCart, showToast]);

  // Partition available and unavailable items
  const availableItems = useMemo(() => cartItems.filter((i) => i.isAvailable !== false), [cartItems]);
  const unavailableItems = useMemo(() => cartItems.filter((i) => i.isAvailable === false), [cartItems]);

  // Group available items by canonical store (BUG-050: never split 1 seller into multiple boxes)
  const storeGroups = useMemo<StoreGroup[]>(() => {
    const groups: Record<string, StoreGroup> = {};

    availableItems.forEach((item) => {
      const canonical = canonicalizeCartStore(item.storeId || item.businessId, item.storeName);
      const storeId = canonical.storeId;
      if (!groups[storeId]) {
        const displayStoreName = canonical.storeName;
        groups[storeId] = {
          id: storeId,
          name: displayStoreName,
          badge: 'Chính Hãng',
          tag: displayStoreName.slice(0, 2).toUpperCase(),
          tagBg: 'bg-emerald-600',
          items: [],
          subtotal: 0,
        };
      }
      groups[storeId].items.push(item);
      if (item.checked) {
        groups[storeId].subtotal += item.price * item.quantity;
      }
    });

    return Object.values(groups);
  }, [availableItems]);

  // Checked items (strictly only available items)
  const checkedItems = useMemo(() => availableItems.filter((i) => i.checked), [availableItems]);
  const checkedItemsCount = useMemo(() => checkedItems.reduce((acc, i) => acc + i.quantity, 0), [checkedItems]);
  const checkedSubtotal = useMemo(() => checkedItems.reduce((acc, i) => acc + i.price * i.quantity, 0), [checkedItems]);
  const totalItemsCount = useMemo(() => availableItems.reduce((acc, i) => acc + i.quantity, 0), [availableItems]);

  const allChecked = useMemo(() => {
    return availableItems.length > 0 && availableItems.every((i) => i.checked);
  }, [availableItems]);

  const hasPhysicalItems = useMemo(() => checkedItems.some((i) => i.type === 'physical'), [checkedItems]);
  const hasEbookItems = useMemo(() => checkedItems.some((i) => i.type === 'ebook'), [checkedItems]);

  const value: CartContextType = {
    cartItems,
    availableItems,
    unavailableItems,
    storeGroups,
    checkedItems,
    checkedItemsCount,
    checkedSubtotal,
    totalItemsCount,
    allChecked,
    hasPhysicalItems,
    hasEbookItems,
    isLoading,
    addItem,
    addToCart,
    removeFromCart,
    updateQuantity,
    changeItemFormat,
    toggleCheckItem,
    toggleStoreCheck,
    selectStoreExclusive,
    toggleAll,
    clearCart,
    clearUnavailableItems,
    fetchServerCart,
  };

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
};

export const useCart = (): CartContextType => {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
};

export default CartContext;
