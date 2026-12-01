"use client";

import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCart } from "@/ui/context/CartContext";
import { useAuth } from "@/ui/context/AuthContext";
import { useToast } from "@/ui/context/ToastContext";
import { addressApi } from "@/ui/api/addressApi";
import { cartApi } from "@/ui/api/cartApi";
import { checkoutApi } from "@/ui/api/checkoutApi";
import { flashSaleApi, invalidateFlashSaleCache } from "@/ui/api/flashSaleApi";
import BookCover from "@/ui/components/common/BookCover";
import { paymentApi } from "@/ui/api/paymentApi";
import { voucherApi } from "@/ui/api/voucherApi";
import { tokenStorage } from "@/ui/api/tokenStorage";
import { realtimeSyncBus } from "@/ui/services/realtimeSyncBus";
import { useFlashSaleRealtimeSync } from "@/ui/hooks/useFlashSaleRealtimeSync";
import CustomLocationSelector from "@/ui/components/common/CustomLocationSelector";
import AddressMapPreview from "@/ui/components/common/AddressMapPreview";
import PaymentCountdownModal from "@/ui/components/checkout/PaymentCountdownModal";

/**
 * CheckoutPage - Migrated to Next.js App Router
 * Full checkout flow supporting COD & PayOS QR payment, Platform/Store/Shipping Vouchers,
 * Address selector with map preview, VAT invoice options.
 */

export default function CheckoutPage() {
  const router = useRouter();
  const { user, isLoggedIn, isLoading: authLoading } = (useAuth() || {}) as any;
  const [suspendedBookIds, setSuspendedBookIds] = useState<string[]>([]);
  const {
    cartItems = [],
    checkedSubtotal = 0,
    checkedItemsCount = 0,
    hasPhysicalItems = false,
    clearCart = () => { },
  } = (useCart() || {}) as any;
  const { showToast } = useToast();

  const [paymentMethod, setPaymentMethod] = useState<string>("COD");
  const [shippingMethod, setShippingMethod] = useState<string>("standard");
  const [useVatInvoice, setUseVatInvoice] = useState<boolean>(false);
  const [vatInvoiceData, setVatInvoiceData] = useState({
    companyName: "",
    taxCode: "",
    companyAddress: "",
    invoiceEmail: "",
  });
  const [note, setNote] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isLoadingSession, setIsLoadingSession] = useState<boolean>(false);
  const [, setSessionId] = useState<string>("");
  const [checkoutPreview, setCheckoutPreview] = useState<any>(null);

  // Payment modal states for PayOS
  const [showPaymentModal, setShowPaymentModal] = useState<boolean>(false);
  const [activePaymentData, setActivePaymentData] = useState<any>(null);
  const [currentOrderId, setCurrentOrderId] = useState<string | null>(null);
  const [currentOrderCode, setCurrentOrderCode] = useState<string | null>(null);
  const [currentOrderGrandTotal, setCurrentOrderGrandTotal] = useState<number>(0);

  // Address states
  const [addresses, setAddresses] = useState<any[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string>("");
  const [showAddressList, setShowAddressList] = useState<boolean>(false);
  const [showNewAddressForm, setShowNewAddressForm] = useState<boolean>(false);
  const [addressForm, setAddressForm] = useState<{
    name: string;
    phone: string;
    province: string;
    district: string;
    ward: string;
    address: string;
    isDefault: boolean;
  }>({
    name: user?.fullName || user?.name || "",
    phone: user?.phone || "",
    province: "",
    district: "",
    ward: "",
    address: "",
    isDefault: true,
  });

  const [directItem, setDirectItem] = useState<any>(null);

  // GUEST GUARD: Redirect to login if not authenticated, then redirect back to checkout
  const hasRedirectedRef = React.useRef(false);
  useEffect(() => {
    // Wait for auth to finish loading
    if (authLoading === undefined || authLoading === true) return;

    if (!isLoggedIn && !hasRedirectedRef.current) {
      hasRedirectedRef.current = true;
      const currentPath = typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/checkout';
      if (currentPath.startsWith('/auth/login')) return;
      sessionStorage.setItem('huki_login_redirect', currentPath);
      router.replace('/auth/login?redirect=' + encodeURIComponent(currentPath));
    }
  }, [isLoggedIn, authLoading, router]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const searchParams = new URLSearchParams(window.location.search);
      const isDirectParam = searchParams.get("direct") === "1";
      if (!isDirectParam) {
        sessionStorage.removeItem("huki_direct_checkout_item");
        setDirectItem(null);
        return;
      }
      const stored = sessionStorage.getItem("huki_direct_checkout_item");
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          setDirectItem(parsed);
        } catch {
          // ignore
        }
      }
    }
  }, []);

  const isDirectMode = Boolean(directItem);
  const checkedItems = useMemo(() => {
    if (isDirectMode && directItem) {
      return [
        {
          ...directItem,
          checked: true,
          type: directItem.type || (directItem.format === "DIGITAL" ? "ebook" : "physical"),
        },
      ];
    }
    return (cartItems || []).filter((i: any) => i.checked);
  }, [isDirectMode, directItem, cartItems]);

  const hasSuspendedItem = useMemo(
    () =>
      checkedItems.some((item: any) =>
        suspendedBookIds.includes(String(item.bookId || item.id))
      ),
    [checkedItems, suspendedBookIds]
  );

  useEffect(() => {
    const unsub = realtimeSyncBus.subscribe((event: any) => {
      if (event?.type === "BOOK_MODERATED") {
        const bId = String((event.payload as any)?.bookId || "");
        const action = (event.payload as any)?.action;
        if (!bId) return;
        if (action === "BLOCK") {
          setSuspendedBookIds((prev) => (prev.includes(bId) ? prev : [...prev, bId]));
          if (checkedItems.some((item: any) => String(item.bookId || item.id) === bId)) {
            showToast(
              {
                title: "Tác phẩm vừa bị tạm khóa",
                message: "Một sản phẩm bạn đang thanh toán vừa bị Ban Quản Trị tạm khóa lưu hành để kiểm duyệt.",
              },
              "warning"
            );
          }
        } else if (action === "UNBLOCK") {
          setSuspendedBookIds((prev) => prev.filter((id) => id !== bId));
        }
      }
    });
    return () => unsub();
  }, [checkedItems, showToast]);

  const ebookItems = checkedItems.filter(
    (i: any) =>
      i.type === "ebook" ||
      i.format === "DIGITAL" ||
      i.format === "EBOOK" ||
      i.format === "BOTH" ||
      i.type === "both" ||
      i.type === "combo" ||
      Boolean(i.hasEbook) ||
      (!i.format && i.type !== "physical") ||
      i.title?.toLowerCase().includes("ebook") ||
      i.title?.toLowerCase().includes("combo")
  );
  const physicalItems = checkedItems.filter(
    (i: any) =>
      i.type === "physical" ||
      i.format === "PHYSICAL" ||
      i.format === "BOTH" ||
      i.type === "both" ||
      i.type === "combo" ||
      Boolean(i.hasPaper) ||
      (typeof i.format === "string" && i.format.toLowerCase().includes("giấy"))
  );
  const hasDigitalOrCombo = ebookItems.length > 0;
  const isPurePhysical = checkedItems.length > 0 && !hasDigitalOrCombo;
  const effectiveHasPhysical = physicalItems.length > 0;

  // Auto-switch payment method to ONLINE_PAYMENT if order cannot use COD (e.g. contains Ebook or Combo)
  useEffect(() => {
    if (!isPurePhysical && paymentMethod === "COD") {
      setPaymentMethod("ONLINE_PAYMENT");
    }
  }, [isPurePhysical, paymentMethod]);

  const rawSubtotal = useMemo(() => {
    return checkedItems.reduce(
      (sum: number, i: any) =>
        sum + (Number(i.price) || 0) * (Number(i.quantity) || 1),
      0
    );
  }, [checkedItems]);
  const shippingFee = effectiveHasPhysical ? 30000 : 0;
  const grandTotal = rawSubtotal + shippingFee;

  // Load user addresses with 2-way sync (Server API + LocalStorage persistence)
  const loadAddresses = useCallback(async () => {
    let resolvedList: any[] = [];

    // 1. Load from server API if logged in
    if (isLoggedIn) {
      try {
        const res = await addressApi.getAddresses();
        if (res.success && Array.isArray(res.data) && res.data.length > 0) {
          resolvedList = res.data;
          try {
            window.localStorage.setItem("huki.user.addresses", JSON.stringify(res.data));
          } catch { }
        }
      } catch (err) {
        console.warn("[Checkout] Failed to load server addresses, trying local cache:", err);
      }
    }

    // 2. Fallback to localStorage if server returned empty or is offline
    if (resolvedList.length === 0 && typeof window !== "undefined") {
      try {
        const saved = window.localStorage.getItem("huki.user.addresses");
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed) && parsed.length > 0) {
            resolvedList = parsed;
          }
        }
      } catch { }
    }

    // 3. Set address state and active address
    if (resolvedList.length > 0) {
      setAddresses(resolvedList);
      const defaultAddr = resolvedList.find((a: any) => a.isDefault) || resolvedList[0];
      setSelectedAddressId(defaultAddr.id);
      setAddressForm({
        name: defaultAddr.name || user?.fullName || user?.name || "",
        phone: defaultAddr.phone || user?.phone || "",
        province: defaultAddr.province || "",
        district: defaultAddr.district || "",
        ward: defaultAddr.ward || "",
        address: defaultAddr.address || "",
        isDefault: Boolean(defaultAddr.isDefault),
      });
      setShowNewAddressForm(false);
    } else {
      setAddresses([]);
      setSelectedAddressId("");
      setAddressForm({
        name: user?.fullName || user?.name || "",
        phone: user?.phone || "",
        province: "",
        district: "",
        ward: "",
        address: "",
        isDefault: true,
      });
      setShowNewAddressForm(true);
    }
  }, [isLoggedIn, user]);

  useEffect(() => {
    loadAddresses();
  }, [loadAddresses]);

  // Selected address object (null if user has not configured any address)
  const activeAddress = useMemo(() => {
    if (selectedAddressId && addresses.length > 0) {
      const found = addresses.find((a: any) => a.id === selectedAddressId);
      if (found) return found;
    }
    if (addresses.length > 0) return addresses[0];
    if (addressForm.name || addressForm.phone || addressForm.address || addressForm.province) {
      return addressForm;
    }
    return null;
  }, [addresses, selectedAddressId, addressForm]);

  const hasValidAddress = Boolean(
    activeAddress &&
    activeAddress.name?.trim() &&
    activeAddress.phone?.trim() &&
    activeAddress.address?.trim() &&
    activeAddress.province?.trim()
  );

  // Voucher states (Shopee style) - from backend API
  const [voucherCodeInput, setVoucherCodeInput] = useState<string>("");
  const [appliedPlatformVoucher, setAppliedPlatformVoucher] = useState<any>(null);
  const [appliedStoreVouchers, setAppliedStoreVouchers] = useState<Record<string, any>>({}); // { storeId: { code, discount } }
  const [appliedShippingVoucher, setAppliedShippingVoucher] = useState<any>(null);
  const [showVoucherDrawer, setShowVoucherDrawer] = useState<boolean>(false);
  const [expandedVoucherCode, setExpandedVoucherCode] = useState<string | null>(null);
  const [voucherError, setVoucherError] = useState<string>("");
  const [showAllPlatformVouchers, setShowAllPlatformVouchers] = useState<boolean>(false);
  const [showAllStoreVouchers, setShowAllStoreVouchers] = useState<Record<string, boolean>>({});
  const [showAllShippingVouchers, setShowAllShippingVouchers] = useState<boolean>(false);
  const [availableVouchers, setAvailableVouchers] = useState<{
    platform: any[];
    stores: Record<string, any>;
    shipping: any[];
  }>({
    platform: [],
    stores: {},
    shipping: [],
  });
  const [walletStoresInfo, setWalletStoresInfo] = useState<Array<{ id: string; businessId?: string; name: string }>>([]);
  const [, setIsLoadingVouchers] = useState<boolean>(false);

  // Load saved vouchers from User's Wallet (Only saved vouchers in wallet can be used)
  useEffect(() => {
    const loadWalletVouchers = async () => {
      if (!isLoggedIn) return;
      setIsLoadingVouchers(true);
      try {
        const res = await voucherApi.getWalletVouchers();
        if (res.success && res.data) {
          const platformDiscount = res.data.platform?.discount || [];
          const shippingFreeship = res.data.platform?.freeship || [];
          const storeMap: Record<string, any[]> = {};
          const storesInfo: Array<{ id: string; businessId?: string; name: string }> = [];

          if (Array.isArray(res.data.stores)) {
            res.data.stores.forEach((sg: any) => {
              if (sg.store?.id) {
                storesInfo.push({
                  id: sg.store.id,
                  businessId: sg.store.businessId,
                  name: sg.store.name || "Gian hàng đối tác",
                });
              }
              if (Array.isArray(sg.vouchers)) {
                if (sg.store?.id) {
                  storeMap[sg.store.id] = sg.vouchers;
                }
                if (sg.store?.businessId) {
                  storeMap[sg.store.businessId] = sg.vouchers;
                }
              }
            });
          }

          setWalletStoresInfo(storesInfo);
          setAvailableVouchers({
            platform: platformDiscount,
            shipping: shippingFreeship,
            stores: storeMap,
          });

          // Auto-apply voucher passed from Cart page
          try {
            const cartVoucherStr = sessionStorage.getItem('huki_cart_selected_voucher');
            if (cartVoucherStr) {
              const cartVoucher = JSON.parse(cartVoucherStr);
              if (cartVoucher?.code) {
                const found = platformDiscount.find((v: any) => v.code === cartVoucher.code) || cartVoucher;
                handleApplyPlatformVoucher(found);
              }
            }
          } catch { }
        }
      } catch (err) {
        console.warn("Failed to load wallet vouchers:", err);
      } finally {
        setIsLoadingVouchers(false);
      }
    };
    loadWalletVouchers();
  }, [isLoggedIn, checkedItems]);

  // Apply platform voucher
  const handleApplyPlatformVoucher = async (voucher: any) => {
    const appFormat = (voucher.applicableFormat || "ALL").toUpperCase();
    let eligibleSubtotal = rawSubtotal;

    if (appFormat === "DIGITAL") {
      const ebookSubtotal = ebookItems.reduce(
        (sum: number, i: any) => sum + (Number(i.price) || 0) * (Number(i.quantity) || 1),
        0
      );
      if (ebookItems.length === 0 || ebookSubtotal <= 0) {
        showToast(
          {
            title: "Không thể áp dụng",
            message: "Voucher này chỉ áp dụng cho ấn phẩm Ebook DRM. Đơn hàng của bạn chưa có Ebook.",
          },
          "warning"
        );
        return;
      }
      eligibleSubtotal = ebookSubtotal;
    } else if (appFormat === "PHYSICAL") {
      const physicalSubtotal = physicalItems.reduce(
        (sum: number, i: any) => sum + (Number(i.price) || 0) * (Number(i.quantity) || 1),
        0
      );
      if (physicalItems.length === 0 || physicalSubtotal <= 0) {
        showToast(
          {
            title: "Không thể áp dụng",
            message: "Voucher này chỉ áp dụng cho Sách Giấy vật lý. Đơn hàng của bạn chưa có Sách Giấy.",
          },
          "warning"
        );
        return;
      }
      eligibleSubtotal = physicalSubtotal;
    }

    try {
      const res = await voucherApi.validateVoucher({
        code: voucher.code,
        orderSubtotal: eligibleSubtotal,
      });
      if (res.success && res.data?.valid) {
        setAppliedPlatformVoucher({
          code: voucher.code,
          discount: res.data.discount,
          label: `${voucher.name} - Giảm ${res.data.discount?.toLocaleString("vi-VN")}đ`,
        });
        setVoucherError("");
        showToast(
          {
            title: "Đã áp dụng Voucher!",
            message: `Giảm ${res.data.discount?.toLocaleString("vi-VN")}đ (${appFormat === "DIGITAL" ? "Chỉ Ebook" : appFormat === "PHYSICAL" ? "Chỉ Sách Giấy" : "Toàn Đơn"})`,
          },
          "success"
        );
      } else {
        setVoucherError(res.data?.reason || "Voucher không hợp lệ");
      }
    } catch {
      setVoucherError("Không thể áp dụng voucher");
    }
  };

  // Canonical store groups present in current checkout order (strictly grouped by storeId, SSOT from checkoutPreview)
  const storeGroups = useMemo(() => {
    const groups: {
      canonicalId: string;
      storeName: string;
      allIds: Set<string>;
      items: any[];
      subtotal: number;
    }[] = [];

    // Map each bookId(+format) and storeId to authoritative backend checkout preview group
    const serverBookStoreMap = new Map<string, string>();
    const serverGroupInfoMap = new Map<string, { storeId: string; storeName?: string }>();
    (checkoutPreview?.groups || []).forEach((group: any) => {
      const gStoreId = String(group.storeId || "").trim();
      if (gStoreId) {
        serverGroupInfoMap.set(gStoreId.toLowerCase(), {
          storeId: gStoreId,
          storeName: group.storeName,
        });
      }
      (group.items || []).forEach((item: any) => {
        if (item.bookId && gStoreId) {
          serverBookStoreMap.set(`${item.bookId}:${item.format || ""}`, gStoreId);
          serverBookStoreMap.set(item.bookId, gStoreId);
        }
      });
    });

    checkedItems.forEach((item: any) => {
      const itemFormat = item.apiFormat || (item.type === "ebook" ? "DIGITAL" : "PHYSICAL");
      const serverStoreId = item.bookId
        ? (serverBookStoreMap.get(`${item.bookId}:${itemFormat}`) || serverBookStoreMap.get(item.bookId))
        : undefined;

      // Resolve strict storeId (do NOT collapse distinct storeIds by businessId)
      const strictStoreId = String(
        serverStoreId ||
        (item.storeId && item.storeId !== "huki-official" ? item.storeId : "") ||
        (item.book?.storeId && item.book.storeId !== "huki-official" ? item.book.storeId : "") ||
        item.store?.id ||
        (item.businessId && item.businessId !== "huki-official" ? item.businessId : "") ||
        (item.book?.businessId && item.book.businessId !== "huki-official" ? item.book.businessId : "") ||
        "huki-official"
      ).trim();

      const groupKey = strictStoreId.toLowerCase();
      const serverGroupInfo = serverGroupInfoMap.get(groupKey);
      const matchedWalletStore = walletStoresInfo.find(
        (ws) =>
          (ws.id && ws.id.toLowerCase() === groupKey) ||
          (ws.businessId && ws.businessId.toLowerCase() === groupKey)
      );

      let group = groups.find((g) => g.canonicalId.toLowerCase() === groupKey);
      if (!group) {
        const genericNames = new Set(["Gian Hàng HUKI", "Gian hàng HUKI", "Gian Hàng Đối Tác"]);
        const candidateNames = [
          serverGroupInfo?.storeName,
          matchedWalletStore?.name,
          item.store?.name,
          item.storeName,
          item.book?.storeName,
          item.book?.business?.displayName,
          item.book?.business?.name,
        ].filter((n) => n && !genericNames.has(String(n).trim()));

        const storeName =
          (candidateNames[0] ? String(candidateNames[0]).trim() : "") ||
          (strictStoreId === "huki-official" ? "Nhà Sách HuKi Official" : "Gian Hàng Đối Tác");

        group = {
          canonicalId: serverGroupInfo?.storeId || strictStoreId,
          storeName,
          allIds: new Set<string>([groupKey]),
          items: [],
          subtotal: 0,
        };
        if (matchedWalletStore?.id) group.allIds.add(matchedWalletStore.id.toLowerCase());
        if (matchedWalletStore?.businessId) group.allIds.add(matchedWalletStore.businessId.toLowerCase());
        groups.push(group);
      }

      group.items.push(item);
      group.subtotal += (Number(item.price) || 0) * (Number(item.quantity) || 1);
    });

    return groups;
  }, [checkedItems, checkoutPreview, walletStoresInfo]);

  // Active store IDs present in current checkout order
  const activeStoreIds = useMemo(() => {
    const ids = new Set<string>();
    storeGroups.forEach((g) => {
      ids.add(g.canonicalId);
      g.allIds.forEach((id) => ids.add(id));
    });
    return Array.from(ids);
  }, [storeGroups]);

  // Apply store voucher
  const handleApplyStoreVoucher = async (storeId: string, voucher: any) => {
    const targetGroup = storeGroups.find(
      (g) =>
        g.canonicalId.toLowerCase() === String(storeId).toLowerCase() ||
        g.allIds.has(String(storeId).toLowerCase())
    );

    if (!targetGroup || targetGroup.items.length === 0) {
      showToast(
        {
          title: "Không thể áp dụng",
          message: "Đơn hàng hiện tại không có sản phẩm nào thuộc gian hàng này.",
        },
        "warning"
      );
      return;
    }

    const appFormat = (voucher.applicableFormat || "ALL").toUpperCase();
    const groupEbookItems = targetGroup.items.filter((i: any) => i.type === "ebook" || i.format === "DIGITAL");
    const groupPhysicalItems = targetGroup.items.filter((i: any) => i.type === "physical" || i.format === "PHYSICAL");

    let eligibleStoreSubtotal = targetGroup.subtotal;
    if (appFormat === "DIGITAL") {
      if (groupEbookItems.length === 0) {
        showToast(
          {
            title: "Không thể áp dụng",
            message: `Voucher "${voucher.code}" chỉ áp dụng cho Ebook DRM của gian hàng. Giỏ hàng chưa có Ebook từ shop này.`,
          },
          "warning"
        );
        return;
      }
      eligibleStoreSubtotal = groupEbookItems.reduce(
        (sum: number, i: any) => sum + (Number(i.price) || 0) * (Number(i.quantity) || 1),
        0
      );
    } else if (appFormat === "PHYSICAL") {
      if (groupPhysicalItems.length === 0) {
        showToast(
          {
            title: "Không thể áp dụng",
            message: `Voucher "${voucher.code}" chỉ áp dụng cho Sách Giấy vật lý của gian hàng. Giỏ hàng chưa có Sách Giấy từ shop này.`,
          },
          "warning"
        );
        return;
      }
      eligibleStoreSubtotal = groupPhysicalItems.reduce(
        (sum: number, i: any) => sum + (Number(i.price) || 0) * (Number(i.quantity) || 1),
        0
      );
    }

    if (voucher.minOrderAmount && eligibleStoreSubtotal < voucher.minOrderAmount) {
      showToast(
        {
          title: "Chưa đủ điều kiện",
          message: `Tổng tiền ${appFormat === "DIGITAL" ? "Ebook" : appFormat === "PHYSICAL" ? "Sách giấy" : "sản phẩm"} của shop chưa đạt mức tối thiểu ${Number(voucher.minOrderAmount).toLocaleString("vi-VN")}đ (Hiện có: ${eligibleStoreSubtotal.toLocaleString("vi-VN")}đ)`,
        },
        "warning"
      );
      return;
    }

    try {
      const res = await voucherApi.validateVoucher({
        code: voucher.code,
        orderSubtotal: eligibleStoreSubtotal,
        storeId: targetGroup.canonicalId,
      });
      if (res.success && res.data?.valid) {
        const discountVal = res.data.discount ?? 0;
        const voucherData = {
          code: voucher.code,
          discount: discountVal,
          name: voucher.name,
          storeName: targetGroup.storeName,
          applicableFormat: appFormat,
        };

        setAppliedStoreVouchers((prev) => ({
          ...prev,
          [targetGroup.canonicalId]: voucherData,
        }));

        showToast(
          {
            title: "Đã áp dụng Voucher Shop!",
            message: `Giảm ${discountVal.toLocaleString("vi-VN")}đ cho gian hàng ${targetGroup.storeName} (${appFormat === "DIGITAL" ? "Chỉ Ebook" : appFormat === "PHYSICAL" ? "Chỉ Sách Giấy" : "Tất Cả Sách"})`,
          },
          "success"
        );
      } else {
        showToast(
          {
            title: "Không thể áp dụng voucher shop",
            message: res.data?.reason || "Voucher không hợp lệ cho gian hàng này",
          },
          "error"
        );
      }
    } catch {
      showToast({ title: "Lỗi", message: "Không thể xác thực voucher shop" }, "error");
    }
  };

  const handleRemoveStoreVoucher = (storeId: string) => {
    const targetGroup = storeGroups.find(
      (g) =>
        g.canonicalId.toLowerCase() === String(storeId).toLowerCase() ||
        g.allIds.has(String(storeId).toLowerCase())
    );

    setAppliedStoreVouchers((prev) => {
      const updated = { ...prev };
      if (targetGroup) {
        delete updated[targetGroup.canonicalId];
      }
      delete updated[storeId];
      return updated;
    });
  };

  // Apply shipping voucher
  const handleApplyShippingVoucher = async (voucher: any) => {
    try {
      const orderAmountForValidation = checkoutPreview?.itemSubtotal ?? rawSubtotal;
      const res = await voucherApi.validateVoucher({
        code: voucher.code,
        orderSubtotal: orderAmountForValidation,
      });
      if (res.success && res.data?.valid) {
        const discountAmount = Number(res.data.discount) > 0 ? Number(res.data.discount) : (Number(voucher.value) || 30000);
        setAppliedShippingVoucher({
          code: voucher.code,
          discount: discountAmount,
          value: Number(voucher.value) || 30000,
          label: `${voucher.name || voucher.code} - Giảm ${discountAmount.toLocaleString("vi-VN")}đ phí vận chuyển`,
        });
        setVoucherError("");
        showToast(
          {
            title: "Đã áp dụng Freeship!",
            message: `Giảm ${discountAmount.toLocaleString("vi-VN")}đ phí vận chuyển`,
          },
          "success"
        );
      } else {
        setVoucherError(res.data?.reason || "Voucher không hợp lệ");
      }
    } catch {
      setVoucherError("Không thể áp dụng voucher");
    }
  };

  // Remove platform voucher
  const handleRemovePlatformVoucher = () => {
    setAppliedPlatformVoucher(null);
    setVoucherError("");
  };

  const handleRemoveShippingVoucher = () => {
    setAppliedShippingVoucher(null);
  };

  // Apply manual voucher code
  const handleApplyManualCode = async () => {
    if (!voucherCodeInput.trim()) return;
    const codeToTest = voucherCodeInput.trim().toUpperCase();
    try {
      // 1. Find in wallet first if present to know scope & storeId
      let matchedWalletVoucher: any = null;
      if (availableVouchers.platform.some((v) => v.code === codeToTest)) {
        matchedWalletVoucher = availableVouchers.platform.find((v) => v.code === codeToTest);
      } else if (availableVouchers.shipping.some((v) => v.code === codeToTest)) {
        matchedWalletVoucher = availableVouchers.shipping.find((v) => v.code === codeToTest);
      } else {
        for (const [sId, sList] of Object.entries(availableVouchers.stores)) {
          const found = (sList as any[]).find((v: any) => v.code === codeToTest);
          if (found) {
            matchedWalletVoucher = { ...found, storeId: sId };
            break;
          }
        }
      }

      if (matchedWalletVoucher) {
        if (matchedWalletVoucher.type === "FREE_SHIPPING") {
          await handleApplyShippingVoucher(matchedWalletVoucher);
        } else if (matchedWalletVoucher.scope === "STORE" || matchedWalletVoucher.storeId) {
          const targetStoreId = matchedWalletVoucher.storeId;
          const matchingGroup = storeGroups.find(
            (g) =>
              g.canonicalId.toLowerCase() === String(targetStoreId).toLowerCase() ||
              g.allIds.has(String(targetStoreId).toLowerCase())
          );
          if (!matchingGroup) {
            setVoucherError("Mã voucher này thuộc gian hàng khác, đơn hàng hiện tại không có sản phẩm của gian hàng này.");
            return;
          }
          await handleApplyStoreVoucher(matchingGroup.canonicalId, matchedWalletVoucher);
        } else {
          await handleApplyPlatformVoucher(matchedWalletVoucher);
        }
        setVoucherCodeInput("");
        setVoucherError("");
        return;
      }

      // 2. If not matched directly in local wallet object, validate against API
      const storeIdForValidation = storeGroups.length === 1 ? storeGroups[0].canonicalId : undefined;
      let res = await voucherApi.validateVoucher({
        code: codeToTest,
        orderSubtotal: storeGroups.length === 1 ? storeGroups[0].subtotal : rawSubtotal,
        storeId: storeIdForValidation,
      });

      // If multi-store order and direct check was not valid, test candidate store groups
      if ((!res.success || !res.data?.valid) && storeGroups.length > 1) {
        for (const group of storeGroups) {
          try {
            const testRes = await voucherApi.validateVoucher({
              code: codeToTest,
              orderSubtotal: group.subtotal,
              storeId: group.canonicalId,
            });
            if (testRes.success && testRes.data?.valid) {
              res = testRes;
              break;
            }
          } catch {
            // continue
          }
        }
      }

      if (res.success && res.data?.valid && res.data?.voucher) {
        const v = res.data.voucher;
        if (v.type === "FREE_SHIPPING") {
          await handleApplyShippingVoucher(v);
        } else if (v.scope === "STORE" && v.storeId) {
          const matchingGroup = storeGroups.find(
            (g) =>
              g.canonicalId.toLowerCase() === String(v.storeId).toLowerCase() ||
              g.allIds.has(String(v.storeId).toLowerCase())
          );
          if (!matchingGroup) {
            setVoucherError("Mã voucher này thuộc gian hàng khác, đơn hàng hiện tại không có sản phẩm của gian hàng này.");
            return;
          }
          await handleApplyStoreVoucher(matchingGroup.canonicalId, v);
        } else {
          await handleApplyPlatformVoucher(v);
        }
        setVoucherCodeInput("");
        setVoucherError("");
      } else {
        setVoucherError(res.data?.reason || "Voucher không hợp lệ hoặc chưa được lưu vào ví");
      }
    } catch (err: any) {
      setVoucherError(err?.message || "Không thể xác thực mã voucher");
    }
  };

  const [flashSaleSyncTick, setFlashSaleSyncTick] = useState(0);
  const hadFlashSaleInPreviewRef = useRef(false);

  const checkoutBookIds = useMemo(
    () =>
      checkedItems
        .map((it: any) => String(it.bookId || it.id || ""))
        .filter(Boolean),
    [checkedItems],
  );

  useFlashSaleRealtimeSync({
    enabled: isLoggedIn && checkoutBookIds.length > 0,
    bookIds: checkoutBookIds,
    onUpdate: (evtPayload) => {
      invalidateFlashSaleCache();
      setFlashSaleSyncTick((n) => n + 1);
      if (evtPayload?.eventType === "flash_sale.early_ending_scheduled") {
        showToast(
          {
            title: "Flash Sale sắp kết thúc sớm!",
            message:
              "Khung giờ Flash Sale chỉ còn 5 phút. Vui lòng hoàn tất thanh toán trước khi giá ưu đãi đóng lại.",
          },
          "warning",
        );
      }
    },
  });

  // Trigger checkout preview with vouchers
  useEffect(() => {
    if (!isLoggedIn || checkedItems.length === 0) return;

    let isMounted = true;
    const fetchCheckoutSession = async () => {
      setIsLoadingSession(true);
      try {
        const platformVoucherCode = appliedPlatformVoucher?.code;
        const storeVoucherCodes: Record<string, string> = {};
        Object.entries(appliedStoreVouchers || {}).forEach(([storeId, applied]: [string, any]) => {
          if (applied?.code) {
            storeVoucherCodes[storeId] = applied.code;
          }
        });
        const shippingVoucherCode = appliedShippingVoucher?.code;

        const payload: any = {
          addressId: effectiveHasPhysical ? (selectedAddressId || undefined) : undefined,
          shippingAddress:
            !selectedAddressId && effectiveHasPhysical && activeAddress
              ? {
                recipientName: activeAddress.name || user?.fullName || "Khách Hàng",
                phone: activeAddress.phone || user?.phone || "0988123456",
                line1: activeAddress.address || "",
                ward: activeAddress.ward || "",
                district: activeAddress.district || "",
                province: activeAddress.province || "",
              }
              : undefined,
          note: note.trim() || undefined,
          platformVoucherCode,
          storeVoucherCodes:
            Object.keys(storeVoucherCodes).length > 0 ? storeVoucherCodes : undefined,
          shippingVoucherCode,
        };

        if (isDirectMode && directItem) {
          const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(directItem.bookId || directItem.id);
          if (!isUUID) {
            return;
          }
          payload.directItem = {
            bookId: directItem.bookId || directItem.id,
            format:
              directItem.format === "BOTH" || directItem.type === "hybrid"
                ? "BOTH"
                : directItem.format === "DIGITAL" || directItem.type === "ebook"
                  ? "DIGITAL"
                  : "PHYSICAL",
            quantity: Number(directItem.quantity) || 1,
          };
        } else {
          payload.cartItemIds = checkedItems
            .map((it: any) => it.id)
            .filter((id: any) => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
        }

        const res = await checkoutApi.previewCheckout(payload);

        if (isMounted && res.success && res.data?.sessionId) {
          const nextHasFlashSale = Boolean(
            res.data.groups?.some((g: any) =>
              g.items?.some((it: any) => Boolean(it.isFlashSale)),
            ),
          );
          if (hadFlashSaleInPreviewRef.current && !nextHasFlashSale && flashSaleSyncTick > 0) {
            showToast(
              {
                title: "Giá Flash Sale đã cập nhật",
                message:
                  "Ưu đãi Flash Sale cho sản phẩm vừa kết thúc. Hệ thống đã tự động tính lại tổng thanh toán theo giá hiện hành.",
              },
              "warning",
            );
          }
          hadFlashSaleInPreviewRef.current = nextHasFlashSale;
          setSessionId(res.data.sessionId);
          setCheckoutPreview(res.data);
        }
      } catch {
        // Fallback gracefully
      } finally {
        if (isMounted) setIsLoadingSession(false);
      }
    };

    fetchCheckoutSession();
    return () => {
      isMounted = false;
    };
  }, [
    isLoggedIn,
    isDirectMode,
    directItem?.bookId,
    directItem?.id,
    directItem?.format,
    directItem?.quantity,
    checkedItems.length,
    checkedItems.map((i: any) => i.id).join(','),
    effectiveHasPhysical,
    selectedAddressId,
    note,
    appliedPlatformVoucher?.code,
    appliedShippingVoucher?.code,
    JSON.stringify(appliedStoreVouchers),
    flashSaleSyncTick,
  ]);

  const serverUnitPrices = useMemo(() => {
    const prices = new Map();
    for (const group of checkoutPreview?.groups || []) {
      for (const item of group.items || []) prices.set(item.bookId, item);
    }
    return prices;
  }, [checkoutPreview]);

  // Pricing calculations: checkoutPreview from backend is the single source of truth
  const effectivePlatformDiscount =
    checkoutPreview?.platformDiscountTotal !== undefined && checkoutPreview?.platformDiscountTotal !== null
      ? Number(checkoutPreview.platformDiscountTotal)
      : Number(appliedPlatformVoucher?.discount) || 0;

  const effectiveStoreDiscount =
    checkoutPreview?.storeDiscountTotal !== undefined && checkoutPreview?.storeDiscountTotal !== null
      ? Number(checkoutPreview.storeDiscountTotal)
      : storeGroups.reduce((sum, g) => {
        const v = appliedStoreVouchers[g.canonicalId];
        return sum + (Number(v?.discount) || 0);
      }, 0);

  const effectiveDiscountTotal =
    checkoutPreview?.discountTotal !== undefined && checkoutPreview?.discountTotal !== null
      ? Number(checkoutPreview.discountTotal)
      : effectivePlatformDiscount + effectiveStoreDiscount;

  const physicalStoreCount = useMemo(() => {
    const count = storeGroups.filter((g) =>
      g.items.some((it: any) => it.type !== "ebook" && it.format !== "DIGITAL")
    ).length;
    return count > 0 ? count : effectiveHasPhysical ? 1 : 0;
  }, [storeGroups, effectiveHasPhysical]);

  const rawShippingFee = useMemo(() => {
    return effectiveHasPhysical ? physicalStoreCount * 30000 : 0;
  }, [effectiveHasPhysical, physicalStoreCount]);

  const effectiveShippingFee =
    checkoutPreview?.shippingTotal !== undefined && checkoutPreview?.shippingTotal !== null
      ? Number(checkoutPreview.shippingTotal)
      : rawShippingFee;

  const effectiveShippingDiscount =
    checkoutPreview?.shippingDiscountTotal !== undefined && checkoutPreview?.shippingDiscountTotal !== null
      ? Number(checkoutPreview.shippingDiscountTotal)
      : appliedShippingVoucher
        ? Math.min(effectiveShippingFee, Number(appliedShippingVoucher.discount || appliedShippingVoucher.value || 30000))
        : 0;

  const effectiveFinalShipping = Math.max(0, effectiveShippingFee - effectiveShippingDiscount);

  const calculatedGrandTotal =
    checkoutPreview?.grandTotal !== undefined && checkoutPreview?.grandTotal !== null
      ? Number(checkoutPreview.grandTotal)
      : Math.max(0, (checkoutPreview?.itemSubtotal ?? rawSubtotal) - effectiveDiscountTotal) + effectiveFinalShipping;

  const handleSaveNewAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !addressForm.name.trim() ||
      !addressForm.phone.trim() ||
      !addressForm.address.trim() ||
      !addressForm.province.trim() ||
      !addressForm.ward.trim()
    ) {
      showToast(
        {
          title: "Thông tin chưa đầy đủ",
          message: "Vui lòng điền đầy đủ họ tên, số điện thoại, Tỉnh/Thành phố, Phường/Xã và địa chỉ chi tiết.",
        },
        "warning"
      );
      return;
    }

    let savedId = `addr-${Date.now()}`;
    let newAddrRecord: any = {
      id: savedId,
      name: addressForm.name.trim(),
      phone: addressForm.phone.trim(),
      province: addressForm.province.trim(),
      district: (addressForm.district || addressForm.ward).trim(),
      ward: addressForm.ward.trim(),
      address: addressForm.address.trim(),
      isDefault: Boolean(addressForm.isDefault),
    };

    if (isLoggedIn) {
      try {
        const res = await addressApi.createAddress({
          name: newAddrRecord.name,
          phone: newAddrRecord.phone,
          province: newAddrRecord.province,
          district: newAddrRecord.district,
          ward: newAddrRecord.ward,
          address: newAddrRecord.address,
          isDefault: newAddrRecord.isDefault,
        });

        if (res.success && res.data) {
          savedId = res.data.id;
          newAddrRecord = res.data;
        } else if (!res.success && res.error?.statusCode && res.error.statusCode < 500) {
          showToast(
            {
              title: "Địa chỉ chưa hợp lệ",
              message: res.error.message || "Vui lòng kiểm tra lại số điện thoại và thông tin địa chỉ.",
            },
            "error"
          );
          return;
        }
      } catch (err) {
        console.warn("[Checkout] Failed to persist address to server, saving locally:", err);
      }
    }

    // Always persist to localStorage for 2-way sync with /profile/addresses
    const nextList = [newAddrRecord, ...addresses.filter((a: any) => a.id !== savedId)];
    setAddresses(nextList);
    setSelectedAddressId(savedId);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem("huki.user.addresses", JSON.stringify(nextList));
      } catch { }
    }

    setShowNewAddressForm(false);
    setShowAddressList(false);
    showToast(
      {
        title: "Lưu địa chỉ thành công",
        message: "Địa chỉ giao hàng đã được lưu và áp dụng cho các lần mua sau.",
      },
      "success"
    );
  };

  const handlePlaceOrder = async () => {
    if (hasSuspendedItem) {
      showToast(
        {
          title: "Sản phẩm vừa bị tạm khóa",
          message: "Có tác phẩm trong đơn hàng vừa bị tạm khóa lưu hành để kiểm duyệt. Vui lòng quay lại giỏ hàng để bỏ chọn sản phẩm này.",
        },
        "error"
      );
      return;
    }
    if (isDirectMode ? !directItem : checkedItemsCount === 0) {
      showToast(
        {
          title: "Giỏ hàng trống",
          message: "Chưa có sản phẩm nào được chọn để thanh toán.",
        },
        "warning"
      );
      router.push("/cart");
      return;
    }

    if (effectiveHasPhysical && !hasValidAddress) {
      showToast(
        {
          title: "Thiếu địa chỉ nhận hàng",
          message:
            "Bạn đang mua sách giấy vật lý. Vui lòng thêm/chọn địa chỉ nhận hàng hợp lệ trước khi đặt hàng.",
        },
        "warning"
      );
      setShowNewAddressForm(true);
      return;
    }

    // Shopee Policy: Chặn người bán tự đặt mua sản phẩm của chính mình
    const isSelfPurchase = checkedItems.some((item: any) => {
      const storeId = item.storeId || item.sellerId || item.businessId;
      return (
        (user?.business?.id && storeId === user.business.id) ||
        (user?.id && (storeId === user.id || item.sellerId === user.id))
      );
    });

    if (isSelfPurchase) {
      showToast(
        {
          title: "Không thể đặt hàng",
          message: "Bạn không thể đặt mua sản phẩm từ gian hàng của chính mình (chính sách Shopee chống tự đặt đơn).",
        },
        "error"
      );
      return;
    }

    setIsSubmitting(true);

    const hasToken = Boolean(tokenStorage.getAccessToken());

    if (isLoggedIn || hasToken) {
      try {
        // 1. Sync checked items to server cart ONLY if in Cart mode (NOT Direct mode)
        let syncedServerItems: any[] = [];
        if (!isDirectMode) {
          try {
            const serverCartRes = await cartApi.getCart();
            syncedServerItems =
              serverCartRes.success && serverCartRes.data?.items
                ? serverCartRes.data.items
                : [];

            for (const item of checkedItems) {
              const isUUID =
                typeof item.bookId === "string" &&
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
                  item.bookId
                );
              if (isUUID) {
                const apiFormat: "PHYSICAL" | "DIGITAL" | "BOTH" =
                  item.apiFormat === "BOTH" ||
                    item.type === "hybrid" ||
                    item.format?.toLowerCase().includes("combo")
                    ? "BOTH"
                    : item.type === "physical" ||
                      item.format?.toLowerCase().includes("giấy")
                      ? "PHYSICAL"
                      : "DIGITAL";
                const exists = syncedServerItems.some(
                  (si: any) => si.bookId === item.bookId && si.format === apiFormat
                );
                if (!exists) {
                  try {
                    const addRes = await cartApi.addToCart({
                      bookId: item.bookId,
                      format: apiFormat,
                      quantity: item.quantity || 1,
                    });
                    if (addRes.success && addRes.data?.items) {
                      syncedServerItems = addRes.data.items;
                    }
                  } catch {
                    // ignore
                  }
                }
              }
            }
          } catch {
            // ignore
          }
        }

        // 2. Generate or refresh checkout session
        const vatSummary = useVatInvoice
          ? `[HĐĐT MISA: ${vatInvoiceData.companyName || 'DN'} - MST: ${vatInvoiceData.taxCode || 'N/A'} - Email: ${vatInvoiceData.invoiceEmail || 'N/A'}]`
          : '';
        const combinedNote = useVatInvoice
          ? note.trim()
            ? `${note.trim()} ${vatSummary}`
            : vatSummary
          : note.trim();
        const finalNote = combinedNote ? combinedNote.slice(0, 500) : undefined;

        if (useVatInvoice && typeof window !== "undefined") {
          try {
            localStorage.setItem(
              "huki_pending_vat_invoice",
              JSON.stringify({
                requested: true,
                companyName: vatInvoiceData.companyName.trim(),
                taxCode: vatInvoiceData.taxCode.trim(),
                companyAddress: vatInvoiceData.companyAddress.trim(),
                invoiceEmail: vatInvoiceData.invoiceEmail.trim(),
                provider: "MISA_MEINVOICE",
                status: "PENDING",
                requestedAt: new Date().toISOString(),
              })
            );
          } catch { }
        }

        const storeVoucherCodes: Record<string, string> = {};
        storeGroups.forEach((g) => {
          const applied = appliedStoreVouchers[g.canonicalId];
          if (applied?.code) {
            storeVoucherCodes[g.canonicalId] = applied.code;
          }
        });

        const shippingAddressPayload = {
          recipientName: activeAddress?.name || user?.fullName || "Khách Hàng",
          phone:
            activeAddress?.phone && activeAddress.phone.length >= 9
              ? activeAddress.phone
              : "0988123456",
          line1: activeAddress?.address || "12 Nguyễn Văn Bảo",
          ward: activeAddress?.ward || "Phường 5",
          district: activeAddress?.district || "Quận Gò Vấp",
          province: activeAddress?.province || "Hồ Chí Minh",
        };

        const isUUID = (id: string | null | undefined) =>
          typeof id === "string" &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

        const validAddressId = effectiveHasPhysical && isUUID(selectedAddressId) ? selectedAddressId : undefined;

        const previewPayload: any = {
          addressId: validAddressId,
          shippingAddress: effectiveHasPhysical ? shippingAddressPayload : undefined,
          note: finalNote,
          platformVoucherCode: appliedPlatformVoucher?.code,
          storeVoucherCodes:
            Object.keys(storeVoucherCodes).length > 0 ? storeVoucherCodes : undefined,
          shippingVoucherCode: appliedShippingVoucher?.code,
        };

        if (isDirectMode && directItem) {
          const targetBookId = directItem.bookId || directItem.id;
          if (!targetBookId) {
            setIsSubmitting(false);
            showToast(
              {
                title: "Lỗi đặt hàng",
                message: "Không tìm thấy thông tin tác phẩm hợp lệ. Vui lòng thử lại.",
              },
              "warning"
            );
            return;
          }
          previewPayload.directItem = {
            bookId: targetBookId,
            format:
              directItem.format === "BOTH" || directItem.type === "hybrid"
                ? "BOTH"
                : directItem.format === "DIGITAL" || directItem.type === "ebook"
                  ? "DIGITAL"
                  : "PHYSICAL",
            quantity: Number(directItem.quantity) || 1,
          };
        } else {
          previewPayload.cartItemIds = checkedItems
            .map((it: any) => {
              if (isUUID(it.id)) return it.id;
              const apiFormat =
                it.apiFormat === "BOTH" ||
                  it.type === "hybrid" ||
                  it.format?.toLowerCase().includes("combo")
                  ? "BOTH"
                  : it.type === "physical" || it.format?.toLowerCase().includes("giấy")
                    ? "PHYSICAL"
                    : "DIGITAL";
              const matched = syncedServerItems.find(
                (si: any) => si.bookId === it.bookId && si.format === apiFormat
              );
              return matched?.id || it.id;
            })
            .filter((id: any) => typeof id === 'string' && id.trim().length > 0);
        }

        const previewRes = await checkoutApi.previewCheckout(previewPayload);
        if (!previewRes.success || !previewRes.data?.sessionId) {
          setIsSubmitting(false);
          showToast(
            {
              title: "Không thể khởi tạo đơn hàng",
              message:
                previewRes.error?.message ||
                "Vui lòng kiểm tra lại địa chỉ nhận hàng và giỏ hàng.",
            },
            "error"
          );
          return;
        }

        const currentSessionId = previewRes.data.sessionId;

        // 3. Confirm order to backend PostgreSQL database
        const idempotencyKey =
          typeof crypto !== "undefined" && crypto.randomUUID
            ? crypto.randomUUID()
            : `idemp-${Date.now()}`;
        const isOnline = paymentMethod === "ONLINE_PAYMENT";

        let affToken: string | undefined = undefined;
        if (typeof window !== "undefined") {
          try {
            affToken =
              localStorage.getItem("huki_aff_click") ||
              localStorage.getItem("huki_aff_code") ||
              undefined;
          } catch { }
          if (!affToken && typeof document !== "undefined") {
            const match = document.cookie
              .split(";")
              .map((c) => c.trim())
              .find((row) => row.startsWith("huki_aff_click="));
            if (match) {
              affToken = decodeURIComponent(match.substring("huki_aff_click=".length));
            } else {
              const codeMatch = document.cookie
                .split(";")
                .map((c) => c.trim())
                .find((row) => row.startsWith("huki_aff_code="));
              if (codeMatch) {
                affToken = decodeURIComponent(codeMatch.substring("huki_aff_code=".length));
              }
            }
          }
        }

        const safeAffToken = affToken && affToken.trim().length > 0
          ? affToken.trim().slice(0, 128)
          : undefined;

        const confirmRes = await checkoutApi.confirmCheckout(
          {
            sessionId: currentSessionId,
            addressId: validAddressId,
            paymentMethod: isOnline ? "ONLINE_PAYMENT" : "COD",
            paymentProvider: isOnline ? "PAYOS" : undefined,
            platformVoucherCode: appliedPlatformVoucher?.code,
            storeVoucherCodes:
              Object.keys(storeVoucherCodes).length > 0 ? storeVoucherCodes : undefined,
            shippingVoucherCode: appliedShippingVoucher?.code,
            affiliateToken: safeAffToken,
          },
          idempotencyKey
        );

        if (confirmRes.success && confirmRes.data?.order) {
          const orderData = confirmRes.data.order;
          if (useVatInvoice && typeof window !== "undefined") {
            try {
              if (orderData.id)
                localStorage.setItem(`huki_order_vat_${orderData.id}`, "true");
              if (orderData.code)
                localStorage.setItem(`huki_order_vat_${orderData.code}`, "true");
              if (
                confirmRes.data.sellerOrders &&
                Array.isArray(confirmRes.data.sellerOrders)
              ) {
                confirmRes.data.sellerOrders.forEach((so: any) => {
                  if (so.id)
                    localStorage.setItem(`huki_order_vat_${so.id}`, "true");
                  if (so.code)
                    localStorage.setItem(`huki_order_vat_${so.code}`, "true");
                });
              }
            } catch {
              // ignore
            }
          }

          // Broadcast realtime order created event to Seller Portal & Admin
          const effectiveSellerOrders = [
            {
              id: orderData.id,
              code: orderData.code,
              items: physicalItems.map((it: any) => ({
                bookId: it.bookId || (typeof it.id === 'string' && it.id.includes('-') ? it.id.split('-').slice(0, 5).join('-') : it.id),
                quantity: Number(it.quantity) || 1,
                format: 'PHYSICAL',
                bookTitle: it.title,
                title: it.title,
              })),
            },
          ];

          if (!isOnline) {
            realtimeSyncBus.publish('ORDER_CREATED', {
              orderId: orderData.id,
              orderCode: orderData.code,
              grandTotal: orderData.grandTotal,
              paymentMethod: 'COD',
              sellerOrders: effectiveSellerOrders,
            });
          }

          realtimeSyncBus.publish('AFFILIATE_COMMISSION_CREATED', {
            orderId: orderData.id,
            orderCode: orderData.code,
          });

          // RT-03: Broadcast realtime inventory reservation update directly from physicalItems
          try {
            if (Array.isArray(physicalItems) && physicalItems.length > 0) {
              physicalItems.forEach((it: any) => {
                const targetBookId = it.bookId || (typeof it.id === 'string' && it.id.includes('-') ? it.id.split('-').slice(0, 5).join('-') : it.id);
                if (targetBookId) {
                  realtimeSyncBus.publish('INVENTORY_UPDATED', {
                    bookId: targetBookId,
                    storeId: it.storeId,
                    action: 'RESERVED',
                    quantityDelta: Number(it.quantity) || 1,
                    bookTitle: it.title,
                    updatedAt: new Date().toISOString(),
                  });
                }
              });
            }
          } catch (invErr) {
            console.warn('Could not broadcast inventory update:', invErr);
          }

          // Free order / 0đ handling
          if (Number(orderData.grandTotal) <= 0 || orderData.paymentStatus === 'SUCCEEDED') {
            setIsSubmitting(false);
            if (isDirectMode && typeof window !== "undefined") {
              sessionStorage.removeItem("huki_direct_checkout_item");
            } else {
              clearCart();
            }
            showToast(
              {
                title: "Đặt hàng thành công!",
                message: `Đơn hàng #${orderData.code} đã được kích hoạt thành công vào Tủ Sách HUKI.`,
              },
              "success"
            );
            setTimeout(() => {
              router.push(
                `/order-success?orderId=${orderData.id}&code=${orderData.code}&paymentMethod=FREE`
              );
            }, 300);
            return;
          }

          if (isOnline) {
            setIsSubmitting(false);
            if (isDirectMode && typeof window !== "undefined") {
              sessionStorage.removeItem("huki_direct_checkout_item");
            } else {
              clearCart();
            }
            router.push(`/checkout/payment/${orderData.id}`);
            return;
          }

          if (isDirectMode && typeof window !== "undefined") {
            sessionStorage.removeItem("huki_direct_checkout_item");
          } else {
            clearCart();
          }
          showToast(
            {
              title: "Đặt hàng thành công!",
              message: `Đơn hàng #${orderData.code} đã được tạo và gửi đến các nhà sách.`,
            },
            "success"
          );
          setTimeout(() => {
            router.push(
              `/order-success?orderId=${orderData.id}&code=${orderData.code}&paymentMethod=COD`
            );
          }, 300);
          return;
        } else {
          setIsSubmitting(false);
          const errorDetail =
            Array.isArray(confirmRes.error?.details) && confirmRes.error.details.length > 0
              ? confirmRes.error.details.map((d: any) => d.message || d).join(", ")
              : typeof confirmRes.error?.details === "string"
                ? confirmRes.error.details
                : "";
          const errMsg =
            errorDetail ||
            confirmRes.error?.message ||
            "Có lỗi khi xác nhận đơn hàng từ máy chủ.";
          if (
            String(confirmRes.error?.code || "") === "FLASH_SALE_NOT_ACTIVE" ||
            errMsg.toLowerCase().includes("flash sale")
          ) {
            invalidateFlashSaleCache();
            setFlashSaleSyncTick((n) => n + 1);
          }
          showToast(
            {
              title: "Đặt hàng không thành công",
              message: errMsg,
            },
            "error"
          );
          return;
        }
      } catch (err) {
        console.error("Order creation error:", err);
        setIsSubmitting(false);
        showToast(
          {
            title: "Lỗi xử lý đơn hàng",
            message:
              err instanceof Error
                ? err.message
                : "Không thể kết nối đến máy chủ.",
          },
          "error"
        );
        return;
      }
    }
    // NOTE: Guest users are redirected to login at the top of this component.
    // This code path should never be reached for unauthenticated users.
  };

  return (
    <div className="w-full bg-[var(--theme-background,#F2FBF9)] text-[var(--theme-text,#1c1b1f)] font-body-md antialiased min-h-screen pb-10 transition-colors duration-200">
      {/* Checkout Breadcrumb Bar */}
      <div className="bg-[var(--theme-surface,#ffffff)] border-b border-[var(--theme-border,#e8e5df)] py-2 px-3 sm:px-5 lg:px-6 shadow-2xs">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <nav className="flex items-center gap-1.5 text-[11px] text-[var(--theme-text-muted,#49454f)] mb-0.5">
              <Link
                className="hover:text-[var(--theme-primary,#003B2B)] transition-colors"
                href="/"
              >
                Trang chủ
              </Link>
              <span className="material-symbols-outlined text-[11px] opacity-40">
                chevron_right
              </span>
              <Link
                className="hover:text-[var(--theme-primary,#003B2B)] transition-colors"
                href="/cart"
              >
                Giỏ hàng
              </Link>
              <span className="material-symbols-outlined text-[11px] opacity-40">
                chevron_right
              </span>
              <span className="text-[var(--theme-primary,#003B2B)] font-bold">
                Thanh toán
              </span>
            </nav>
            <div className="flex items-baseline gap-2">
              <h1 className="font-editorial text-lg sm:text-xl font-black text-[var(--theme-text,#1c1b1f)] tracking-tight">
                Thanh Toán Đơn Hàng
              </h1>
            </div>
          </div>

          {/* Stepper Indicator */}
          <div className="flex items-center gap-1.5">
            <div className="flex items-center gap-1 text-[var(--theme-primary,#003B2B)] text-[11px] font-semibold">
              <div className="w-5 h-5 rounded-full bg-[var(--theme-primary,#003B2B)]/15 text-[var(--theme-primary,#003B2B)] flex items-center justify-center font-bold text-[10px]">
                <span className="material-symbols-outlined text-[12px]">
                  check
                </span>
              </div>
              <span className="hidden md:inline">Giỏ hàng</span>
            </div>
            <div className="w-6 h-0.5 bg-[var(--theme-primary,#003B2B)]"></div>
            <div className="flex items-center gap-1 text-[var(--theme-primary,#003B2B)] text-[11px] font-bold">
              <div className="w-5 h-5 rounded-full bg-[var(--theme-primary,#003B2B)] text-white flex items-center justify-center text-[10px] shadow-2xs">
                2
              </div>
              <span>Thanh toán</span>
            </div>
            <div className="w-6 h-0.5 bg-[var(--theme-border,#e8e5df)]"></div>
            <div className="flex items-center gap-1 text-[var(--theme-text-muted,#49454f)] text-[11px] opacity-50">
              <div className="w-5 h-5 rounded-full bg-neutral-200 dark:bg-neutral-800 text-[var(--theme-text-muted,#49454f)] flex items-center justify-center text-[10px]">
                3
              </div>
              <span className="hidden md:inline">Hoàn tất</span>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <main className="max-w-7xl w-full mx-auto px-3 sm:px-5 lg:px-6 py-4">
        <div className="grid grid-cols-12 gap-4 lg:gap-5 items-start">
          {/* Left Column (8 Cols): Fulfillment & Delivery Info */}
          <div className="col-span-12 lg:col-span-8 flex flex-col gap-3.5">
            {/* Split Fulfillment Box */}
            <section className="bg-[var(--theme-surface,#ffffff)] rounded-xl border border-[var(--theme-border,#e8e5df)] p-3.5 sm:p-4 shadow-2xs">
              <h2 className="font-editorial text-sm sm:text-base font-bold text-[var(--theme-text,#1c1b1f)] mb-2.5 flex items-center gap-1.5">
                <span className="w-1 h-4 bg-[var(--theme-primary,#003B2B)] rounded-full"></span>
                Phương Thức Giao Nhận &amp; Kích Hoạt Tủ Sách
              </h2>

              <div className="space-y-4">
                {/* Package 1: Ebook DRM (If any) */}
                {ebookItems.length > 0 && (
                  <div className="p-4 rounded-xl bg-[var(--theme-secondary-subtle,#f0fdf4)]/50 border border-[var(--theme-primary,#003B2B)]/20 flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="w-7 h-7 rounded-lg bg-[var(--theme-primary,#003B2B)] text-white flex items-center justify-center text-xs">
                          <span className="material-symbols-outlined text-[16px]">
                            bolt
                          </span>
                        </span>
                        <strong className="text-xs sm:text-sm text-[var(--theme-primary,#003B2B)] font-bold">
                          GÓI 1: EBOOK BẢN QUYỀN DRM ({ebookItems.length} ấn phẩm)
                        </strong>
                      </div>
                      <span className="bg-[var(--theme-primary,#003B2B)] text-white text-[10px] font-bold px-2.5 py-0.5 rounded-full">
                        MIỄN PHÍ SHIP
                      </span>
                    </div>
                    <p className="text-xs text-[var(--theme-text-muted,#49454f)] leading-relaxed pl-9">
                      Kích hoạt ngay lập tức vào <strong>Tủ Sách HUKI</strong> sau khi thanh toán thành công. Đọc trực tiếp trên Web Reader và App di động.
                    </p>
                  </div>
                )}

                {/* Package 2: Physical Books (If any) */}
                {physicalItems.length > 0 && (
                  <div className="p-4 rounded-xl bg-[var(--theme-background,#F2FBF9)]/60 border border-[var(--theme-border,#e8e5df)] flex flex-col gap-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="w-7 h-7 rounded-lg bg-neutral-200 dark:bg-neutral-800 text-[var(--theme-text,#1c1b1f)] flex items-center justify-center text-xs">
                          <span className="material-symbols-outlined text-[16px]">
                            local_shipping
                          </span>
                        </span>
                        <strong className="text-xs sm:text-sm text-[var(--theme-text,#1c1b1f)] font-bold">
                          GÓI 2: SÁCH GIẤY VẬT LÝ ({physicalItems.length} ấn phẩm)
                        </strong>
                      </div>
                      <span className="text-xs text-[var(--theme-text-muted,#49454f)] font-medium">
                        Giao bưu tá 2-3 ngày
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-[var(--theme-border,#e8e5df)]/40">
                      <label
                        onClick={() => setShippingMethod("standard")}
                        className={`p-3 rounded-xl border cursor-pointer flex items-center justify-between text-xs transition-all ${shippingMethod === "standard"
                          ? "border-[var(--theme-primary,#003B2B)] bg-[var(--theme-primary,#003B2B)]/10 font-bold"
                          : "border-[var(--theme-border,#e8e5df)] bg-[var(--theme-surface,#ffffff)]"
                          }`}
                      >
                        <div>
                          <span className="font-bold text-[var(--theme-text,#1c1b1f)] block">
                            Tiêu Chuẩn (2-3 ngày)
                          </span>
                          <span className="text-[11px] text-[var(--theme-text-muted,#49454f)]">
                            Giao bởi GHTK / SPX Express
                          </span>
                        </div>
                        <span className="font-bold text-[var(--theme-primary,#003B2B)]">
                          {(effectiveShippingFee || 20000).toLocaleString("vi-VN")}đ
                        </span>
                      </label>

                      <button
                        type="button"
                        disabled
                        aria-disabled="true"
                        title="Giao hỏa tốc 2 giờ hiện đang tạm ngưng"
                        className="p-3 rounded-xl border border-dashed border-[var(--theme-border,#e8e5df)] bg-gray-100/80 dark:bg-white/5 opacity-50 cursor-not-allowed select-none flex items-center justify-between text-xs text-left pointer-events-none"
                      >
                        <div>
                          <span className="font-bold text-[var(--theme-text-muted,#49454f)] flex items-center gap-1.5 flex-wrap">
                            <span>Hỏa Tốc 2 Giờ (Nội thành)</span>
                            <span className="px-1.5 py-0.5 rounded bg-gray-200 dark:bg-white/10 text-gray-500 text-[9.5px] font-semibold">
                              Chưa hỗ trợ
                            </span>
                          </span>
                          <span className="text-[11px] text-[var(--theme-text-muted,#49454f)]">
                            Giao bởi GrabExpress
                          </span>
                        </div>
                        <span className="font-bold text-gray-400 shrink-0">
                          {Math.max(35000, Math.round((effectiveShippingFee || 20000) * 1.5)).toLocaleString("vi-VN")}đ
                        </span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* Customer & Shipping Address Section */}
            {effectiveHasPhysical && (
              <section className="bg-[var(--theme-surface,#ffffff)] rounded-xl border border-[var(--theme-border,#e8e5df)] p-3.5 sm:p-4 shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <h2 className="font-editorial text-sm sm:text-base font-bold text-[var(--theme-text,#1c1b1f)] flex items-center gap-1.5">
                    <span className="w-1 h-4 bg-[var(--theme-primary,#003B2B)] rounded-full"></span>
                    Thông Tin &amp; Địa Chỉ Nhận Hàng
                  </h2>
                  <div className="flex items-center gap-1.5">
                    {addresses.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowAddressList((prev) => !prev);
                          setShowNewAddressForm(false);
                        }}
                        className="text-[11.5px] text-[var(--theme-primary,#003B2B)] hover:underline font-semibold flex items-center gap-0.5 cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[14px]">
                          swap_horiz
                        </span>
                        {showAddressList ? "Thu gọn" : "Đổi địa chỉ"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setShowNewAddressForm((prev) => !prev);
                        setShowAddressList(false);
                      }}
                      className="text-[11.5px] text-[var(--theme-primary,#003B2B)] hover:bg-[var(--theme-primary,#003B2B)]/15 font-bold flex items-center gap-1 cursor-pointer bg-[var(--theme-primary,#003B2B)]/10 px-2.5 py-1 rounded-md transition-colors"
                    >
                      <span className="material-symbols-outlined text-[14px]">
                        {showNewAddressForm ? "close" : "add"}
                      </span>
                      {showNewAddressForm ? "Hủy" : "Thêm địa chỉ"}
                    </button>
                  </div>
                </div>

                {/* Inline Address Selection List */}
                {showAddressList && addresses.length > 1 && (
                  <div className="mb-3 p-2.5 bg-[var(--theme-background,#F2FBF9)]/50 rounded-lg border border-[var(--theme-border,#e8e5df)] space-y-1.5 animate-in fade-in duration-200">
                    <span className="text-[10.5px] font-bold text-[var(--theme-text-muted,#49454f)] block">
                      Chọn địa chỉ từ sổ địa chỉ của bạn:
                    </span>
                    {addresses.map((addr: any) => {
                      const isSelected = selectedAddressId === addr.id;
                      return (
                        <div
                          key={addr.id}
                          onClick={() => {
                            setSelectedAddressId(addr.id);
                            setShowAddressList(false);
                          }}
                          className={`p-2.5 rounded-lg border text-xs cursor-pointer flex items-center justify-between transition-all ${isSelected
                            ? "border-[var(--theme-primary,#003B2B)] bg-[var(--theme-primary,#003B2B)]/10 font-bold"
                            : "border-[var(--theme-border,#e8e5df)] bg-[var(--theme-surface,#ffffff)] hover:border-[var(--theme-primary,#003B2B)]/40"
                            }`}
                        >
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[var(--theme-text-muted,#49454f)] font-medium text-[11px]">
                                Khách hàng:
                              </span>
                              <span className="font-bold text-[var(--theme-text,#1c1b1f)]">
                                {addr.name}
                              </span>
                              {addr.isDefault && (
                                <span className="bg-[var(--theme-primary,#003B2B)]/10 text-[var(--theme-primary,#003B2B)] text-[8.5px] px-1.5 py-0.2 rounded font-bold ml-1">
                                  Mặc định
                                </span>
                              )}
                            </div>
                            <div className="text-[11px]">
                              <span className="text-[var(--theme-text-muted,#49454f)] font-medium">
                                SĐT:
                              </span>{" "}
                              <span className="font-semibold text-[var(--theme-text,#1c1b1f)]">
                                {addr.phone}
                              </span>
                            </div>
                            <div className="text-[11px] text-[var(--theme-text-muted,#49454f)]">
                              <span className="font-medium text-[var(--theme-text,#1c1b1f)]">
                                Đ/c:
                              </span>{" "}
                              {addr.address}, {addr.ward}, {addr.district},{" "}
                              {addr.province}
                            </div>
                          </div>
                          <span className="material-symbols-outlined text-[16px] text-[var(--theme-primary,#003B2B)]">
                            {isSelected
                              ? "check_circle"
                              : "radio_button_unchecked"}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Empty Address Alert State */}
                {!hasValidAddress && !showNewAddressForm && (
                  <div className="p-4 rounded-xl bg-amber-500/10 border border-dashed border-amber-500/40 text-center flex flex-col items-center gap-2">
                    <span className="w-9 h-9 rounded-lg bg-amber-500/20 text-amber-800 dark:text-amber-300 flex items-center justify-center">
                      <span className="material-symbols-outlined text-[20px]">location_off</span>
                    </span>
                    <div>
                      <h3 className="text-xs sm:text-sm font-bold text-[var(--theme-text,#1c1b1f)]">
                        Bạn chưa có địa chỉ nhận hàng
                      </h3>
                      <p className="text-[11px] text-[var(--theme-text-muted,#49454f)] mt-0.5 max-w-md">
                        Đơn hàng có chứa sách giấy vật lý cần giao bưu tá tận nơi. Vui lòng nhập địa chỉ nhận hàng trước khi thanh toán.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowNewAddressForm(true)}
                      className="mt-0.5 px-4 py-1.5 rounded-lg bg-[var(--theme-primary,#003B2B)] text-white text-xs font-bold shadow-2xs hover:opacity-95 flex items-center gap-1.5 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[15px]">add_location_alt</span>
                      <span>Thêm Địa Chỉ Nhận Hàng</span>
                    </button>
                  </div>
                )}

                {/* Inline New Address Form */}
                {showNewAddressForm && (
                  <div className="space-y-3 animate-in fade-in duration-200">
                    <form
                      onSubmit={handleSaveNewAddress}
                      className="p-3.5 bg-[var(--theme-background,#F2FBF9)]/60 rounded-xl border border-[var(--theme-primary,#003B2B)]/30 space-y-2.5"
                    >
                      <div className="flex items-center justify-between border-b border-[var(--theme-border,#e8e5df)]/60 pb-1.5">
                        <span className="text-xs font-bold text-[var(--theme-text,#1c1b1f)] flex items-center gap-1">
                          <span className="material-symbols-outlined text-[16px] text-[var(--theme-primary,#003B2B)]">
                            add_location_alt
                          </span>
                          Thêm địa chỉ nhận sách mới:
                        </span>
                      </div>

                      <div className="space-y-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[11px] font-semibold text-[var(--theme-text-muted,#49454f)] mb-1">
                              Họ và tên người nhận{" "}
                              <span className="text-rose-500">*</span>
                            </label>
                            <input
                              type="text"
                              required
                              value={addressForm.name}
                              onChange={(e) =>
                                setAddressForm({
                                  ...addressForm,
                                  name: e.target.value,
                                })
                              }
                              placeholder="Ví dụ: Nguyễn Văn An"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--theme-border,#e8e5df)] bg-[var(--theme-surface,#ffffff)] text-xs focus:outline-none focus:border-[var(--theme-primary,#003B2B)] focus:ring-1 focus:ring-[var(--theme-primary,#003B2B)]/15"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-[var(--theme-text-muted,#49454f)] mb-1">
                              Số điện thoại{" "}
                              <span className="text-rose-500">*</span>
                            </label>
                            <input
                              type="tel"
                              required
                              value={addressForm.phone}
                              onChange={(e) =>
                                setAddressForm({
                                  ...addressForm,
                                  phone: e.target.value,
                                })
                              }
                              placeholder="Ví dụ: 0912345678"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--theme-border,#e8e5df)] bg-[var(--theme-surface,#ffffff)] text-xs focus:outline-none focus:border-[var(--theme-primary,#003B2B)] focus:ring-1 focus:ring-[var(--theme-primary,#003B2B)]/15"
                            />
                          </div>
                        </div>

                        <div>
                          <CustomLocationSelector
                            province={addressForm.province}
                            district={addressForm.district}
                            ward={addressForm.ward}
                            onChange={({ province, district, ward }: any) =>
                              setAddressForm((prev) => ({
                                ...prev,
                                province,
                                district,
                                ward,
                              }))
                            }
                            required
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-semibold text-[var(--theme-text-muted,#49454f)] mb-1">
                            Số nhà, tên đường chi tiết{" "}
                            <span className="text-rose-500">*</span>
                          </label>
                          <input
                            type="text"
                            required
                            value={addressForm.address}
                            onChange={(e) =>
                              setAddressForm({
                                ...addressForm,
                                address: e.target.value,
                              })
                            }
                            placeholder="Ví dụ: 12 Nguyễn Văn Bảo"
                            className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--theme-border,#e8e5df)] bg-[var(--theme-surface,#ffffff)] text-xs focus:outline-none focus:border-[var(--theme-primary,#003B2B)] focus:ring-1 focus:ring-[var(--theme-primary,#003B2B)]/15"
                          />
                        </div>

                        <div className="flex items-center justify-end gap-2 pt-1.5 border-t border-[var(--theme-border,#e8e5df)]/60">
                          {addresses.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setShowNewAddressForm(false)}
                              className="px-3 py-1.5 rounded-lg border border-[var(--theme-border,#e8e5df)] text-xs font-semibold hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                            >
                              Đóng
                            </button>
                          )}
                          <button
                            type="submit"
                            className="px-4 py-1.5 rounded-lg bg-[var(--theme-primary,#003B2B)] text-white text-xs font-bold hover:opacity-95 cursor-pointer shadow-2xs"
                          >
                            Lưu &amp; Sử Dụng
                          </button>
                        </div>
                      </div>
                    </form>

                    {/* Live Map Preview while typing / selecting */}
                    <div className="w-full">
                      <AddressMapPreview
                        province={addressForm.province}
                        district={addressForm.district}
                        ward={addressForm.ward}
                        address={addressForm.address}
                        minHeight="min-h-[240px]"
                        collapsible={true}
                        defaultExpanded={false}
                      />
                    </div>
                  </div>
                )}

                {/* Current Active Address Card & Map Preview */}
                {hasValidAddress && !showNewAddressForm && (
                  <div className="space-y-3">
                    <div className="p-3.5 bg-[var(--theme-background,#F2FBF9)]/60 rounded-xl border border-[var(--theme-border,#e8e5df)] text-xs text-[var(--theme-text,#1c1b1f)] flex flex-col gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-[var(--theme-text-muted,#49454f)] font-medium min-w-[95px]">
                          Khách hàng:
                        </span>
                        <strong className="font-bold text-xs sm:text-sm text-[var(--theme-text,#1c1b1f)]">
                          {activeAddress.name}
                        </strong>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-[var(--theme-text-muted,#49454f)] font-medium min-w-[95px]">
                          Số điện thoại:
                        </span>
                        <span className="font-semibold text-xs text-[var(--theme-text,#1c1b1f)]">
                          ({activeAddress.phone})
                        </span>
                      </div>

                      <div className="flex items-start gap-2 pt-2 border-t border-[var(--theme-border,#e8e5df)]/60">
                        <span className="text-[var(--theme-text-muted,#49454f)] font-medium min-w-[95px] flex items-center gap-1 shrink-0 pt-0.5">
                          <span className="material-symbols-outlined text-[15px] text-[var(--theme-primary,#003B2B)]">
                            location_on
                          </span>
                          Địa chỉ:
                        </span>
                        <span className="text-[var(--theme-text,#1c1b1f)] leading-relaxed font-medium">
                          {activeAddress.address}, {activeAddress.ward},{" "}
                          {activeAddress.district}, {activeAddress.province}
                        </span>
                      </div>
                    </div>

                    {/* Live Interactive Map for active destination */}
                    <div className="w-full">
                      <AddressMapPreview
                        province={activeAddress.province}
                        district={activeAddress.district}
                        ward={activeAddress.ward}
                        address={activeAddress.address}
                        minHeight="min-h-[260px]"
                        collapsible={true}
                        defaultExpanded={false}
                      />
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* Payment Methods */}
            <section className="bg-[var(--theme-surface,#ffffff)] rounded-xl border border-[var(--theme-border,#e8e5df)] p-3.5 sm:p-4 shadow-2xs">
              <h2 className="font-editorial text-sm sm:text-base font-bold text-[var(--theme-text,#1c1b1f)] mb-2.5 flex items-center gap-1.5">
                <span className="w-1 h-4 bg-[var(--theme-primary,#003B2B)] rounded-full"></span>
                Phương Thức Thanh Toán
              </h2>

              <div className="space-y-2">
                {/* PayOS VietQR (Active Online Payment) */}
                <label
                  onClick={() => setPaymentMethod("ONLINE_PAYMENT")}
                  className={`p-2.5 sm:p-3 rounded-lg border cursor-pointer flex items-center justify-between transition-all ${paymentMethod === "ONLINE_PAYMENT"
                    ? "border border-[var(--theme-primary,#003B2B)] bg-[var(--theme-primary,#003B2B)]/10 shadow-2xs"
                    : "border-[var(--theme-border,#e8e5df)] bg-[var(--theme-background,#F2FBF9)]/40 hover:border-[var(--theme-primary,#003B2B)]/40"
                    }`}
                >
                  <div className="flex items-center gap-2.5">
                    <span className="w-7.5 h-7.5 rounded-lg bg-gradient-to-br from-emerald-600 to-teal-700 text-white flex items-center justify-center text-xs shadow-2xs shrink-0">
                      <span className="material-symbols-outlined text-[16px]">
                        qr_code_2
                      </span>
                    </span>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-xs text-[var(--theme-text,#1c1b1f)]">
                          Thanh toán trực tuyến PayOS (VietQR)
                        </span>
                        <span className="bg-teal-500/15 text-teal-800 dark:text-teal-300 text-[9px] font-bold px-1.5 py-0.2 rounded border border-teal-500/20">
                          Tức thì · Tự động kích hoạt
                        </span>
                      </div>
                      <span className="text-[10.5px] text-[var(--theme-text-muted,#49454f)] block">
                        Quét mã QR qua tất cả App Ngân hàng hoặc Ví điện tử — Mở khóa đọc ngay
                      </span>
                    </div>
                  </div>
                  <input
                    type="radio"
                    name="pay"
                    checked={paymentMethod === "ONLINE_PAYMENT"}
                    onChange={() => setPaymentMethod("ONLINE_PAYMENT")}
                    className="w-3.5 h-3.5 text-[var(--theme-primary,#003B2B)] focus:ring-[var(--theme-primary,#003B2B)] border-[var(--theme-border,#e8e5df)] cursor-pointer"
                  />
                </label>

                {/* COD Option: Only enabled if order contains 100% pure physical items */}
                {isPurePhysical ? (
                  <label
                    onClick={() => setPaymentMethod("COD")}
                    className={`p-2.5 sm:p-3 rounded-lg border cursor-pointer flex items-center justify-between transition-all ${paymentMethod === "COD"
                      ? "border border-[var(--theme-primary,#003B2B)] bg-[var(--theme-primary,#003B2B)]/10 shadow-2xs"
                      : "border-[var(--theme-border,#e8e5df)] bg-[var(--theme-background,#F2FBF9)]/40 hover:border-[var(--theme-primary,#003B2B)]/40"
                      }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="w-7.5 h-7.5 rounded-lg bg-amber-600 text-white flex items-center justify-center text-xs shadow-2xs shrink-0">
                        <span className="material-symbols-outlined text-[16px]">
                          payments
                        </span>
                      </span>
                      <div>
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-xs text-[var(--theme-text,#1c1b1f)]">
                            Thanh toán khi nhận hàng (COD)
                          </span>
                          <span className="bg-amber-500/15 text-amber-800 dark:text-amber-300 text-[9px] font-bold px-1.5 py-0.2 rounded border border-amber-500/20">
                            Tiền mặt
                          </span>
                        </div>
                        <span className="text-[10.5px] text-[var(--theme-text-muted,#49454f)] block">
                          Thanh toán tiền mặt cho bưu tá khi nhận sách giấy tận nơi
                        </span>
                      </div>
                    </div>
                    <input
                      type="radio"
                      name="pay"
                      checked={paymentMethod === "COD"}
                      onChange={() => setPaymentMethod("COD")}
                      className="w-3.5 h-3.5 text-[var(--theme-primary,#003B2B)] focus:ring-[var(--theme-primary,#003B2B)] border-[var(--theme-border,#e8e5df)] cursor-pointer"
                    />
                  </label>
                ) : (
                  <div className="p-3 rounded-xl border border-dashed border-amber-300 bg-amber-50/60 dark:bg-amber-950/20 text-xs text-[var(--theme-text-muted,#49454f)] flex items-start gap-2.5">
                    <span className="material-symbols-outlined text-[18px] text-amber-600 shrink-0 mt-0.5">
                      lock
                    </span>
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-xs text-gray-700 dark:text-gray-300">Thanh toán khi nhận hàng (COD)</span>
                        <span className="bg-amber-200 text-amber-900 text-[9px] font-bold px-1.5 py-0.2 rounded">Khóa</span>
                      </div>
                      <span className="text-[11px] text-amber-800 dark:text-amber-300 leading-relaxed">
                        Đơn hàng có chứa <strong>Ebook / Combo sách số</strong>: Không áp dụng hình thức COD. Vui lòng thanh toán trực tuyến qua VietQR PayOS để được mở khóa đọc sách ngay lập tức.
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* Note & VAT Invoice */}
            <section className="bg-[var(--theme-surface,#ffffff)] rounded-xl border border-[var(--theme-border,#e8e5df)] p-3.5 sm:p-4 shadow-2xs space-y-2">
              <div>
                <label className="block text-[11.5px] font-semibold text-[var(--theme-text,#1c1b1f)] mb-1">
                  Ghi chú đơn hàng (Tùy chọn)
                </label>
                <input
                  type="text"
                  placeholder={
                    effectiveHasPhysical
                      ? "Ví dụ: Giao giờ hành chính, bọc thêm bìa chống sốc..."
                      : "Ví dụ: Lời nhắn cho tác giả hoặc nhà xuất bản..."
                  }
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-[var(--theme-border,#e8e5df)] bg-[var(--theme-background,#F2FBF9)]/50 text-xs text-[var(--theme-text,#1c1b1f)] focus:outline-none focus:border-[var(--theme-primary,#003B2B)]"
                />
              </div>

              <div className="pt-1.5 border-t border-[var(--theme-border,#e8e5df)]/50 flex items-center justify-between">
                <label className="flex items-center gap-1.5 cursor-pointer text-[11.5px] font-medium text-[var(--theme-text,#1c1b1f)] select-none">
                  <input
                    type="checkbox"
                    checked={useVatInvoice}
                    onChange={(e) => setUseVatInvoice(e.target.checked)}
                    className="w-3.5 h-3.5 rounded text-[var(--theme-primary,#003B2B)] focus:ring-[var(--theme-primary,#003B2B)] border-[var(--theme-border,#e8e5df)] cursor-pointer"
                  />
                  <span>Yêu cầu xuất hóa đơn điện tử VAT (e-Invoice)</span>
                </label>
                <span className="text-[10.5px] text-[var(--theme-text-muted,#49454f)]">
                  Gửi qua Email
                </span>
              </div>

              {useVatInvoice && (
                <div className="pt-3 border-t border-[var(--theme-border,#e8e5df)]/60 space-y-2.5 animate-in fade-in duration-200">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-semibold text-[var(--theme-text,#1c1b1f)] mb-1">
                        Tên công ty / Đơn vị mua hàng <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        placeholder="Ví dụ: CÔNG TY CỔ PHẦN CÔNG NGHỆ..."
                        value={vatInvoiceData.companyName}
                        onChange={(e) => setVatInvoiceData({ ...vatInvoiceData, companyName: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--theme-border,#e8e5df)] bg-white text-xs text-[var(--theme-text,#1c1b1f)] focus:outline-none focus:border-[var(--theme-primary,#003B2B)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-[var(--theme-text,#1c1b1f)] mb-1">
                        Mã số thuế (MST) <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        placeholder="Ví dụ: 0101234567 hoặc 0312345678-001"
                        value={vatInvoiceData.taxCode}
                        onChange={(e) => setVatInvoiceData({ ...vatInvoiceData, taxCode: e.target.value.replace(/[^0-9-]/g, '') })}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--theme-border,#e8e5df)] bg-white text-xs text-[var(--theme-text,#1c1b1f)] focus:outline-none focus:border-[var(--theme-primary,#003B2B)] font-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--theme-text,#1c1b1f)] mb-1">
                      Địa chỉ doanh nghiệp <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      placeholder="Địa chỉ trụ sở chính ghi trên Giấy phép ĐKKD"
                      value={vatInvoiceData.companyAddress}
                      onChange={(e) => setVatInvoiceData({ ...vatInvoiceData, companyAddress: e.target.value })}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--theme-border,#e8e5df)] bg-white text-xs text-[var(--theme-text,#1c1b1f)] focus:outline-none focus:border-[var(--theme-primary,#003B2B)]"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--theme-text,#1c1b1f)] mb-1">
                      Email nhận hóa đơn điện tử (e-Invoice) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="email"
                      placeholder="ketoan@congty.com (nhận file .xml và link tra cứu MISA)"
                      value={vatInvoiceData.invoiceEmail}
                      onChange={(e) => setVatInvoiceData({ ...vatInvoiceData, invoiceEmail: e.target.value })}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--theme-border,#e8e5df)] bg-white text-xs text-[var(--theme-text,#1c1b1f)] focus:outline-none focus:border-[var(--theme-primary,#003B2B)]"
                    />
                  </div>

                  <p className="text-[10.5px] text-emerald-800 bg-emerald-50/80 p-2 rounded-lg border border-emerald-200/60 leading-relaxed flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[15px] shrink-0 text-emerald-600">verified</span>
                    <span>Hóa đơn điện tử VAT hợp lệ (áp dụng cho cả Sách in &amp; Ebook DRM) sẽ được tự động xuất qua hệ sinh thái <strong>MISA meInvoice</strong> và gửi về email sau khi đơn hàng giao thành công.</span>
                  </p>
                </div>
              )}
            </section>
          </div>

          {/* Right Column (4 Cols): Order Summary & Placement */}
          <div className="col-span-12 lg:col-span-4 flex flex-col gap-4">
            <div className="sticky top-16 bg-[var(--theme-surface,#ffffff)] border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-sm flex flex-col gap-4">
              <h2 className="font-editorial text-base sm:text-lg font-bold text-slate-900 pb-3 border-b border-slate-100 flex items-center justify-between">
                <span>Đơn Hàng ({checkedItems.length} ấn phẩm)</span>
                {isLoadingSession && (
                  <span className="text-xs text-slate-400 font-normal animate-pulse">
                    Đang tính giá...
                  </span>
                )}
              </h2>

              {/* Items Grouped by Store List */}
              <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
                {storeGroups.map((group) => {
                  const appliedVoucher = appliedStoreVouchers[group.canonicalId];
                  return (
                    <div
                      key={group.canonicalId}
                      className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 sm:p-3.5 space-y-2.5"
                    >
                      <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-200/60 font-medium">
                        <span className="font-bold text-slate-800 flex items-center gap-1.5">
                          <span className="material-symbols-outlined text-base text-amber-600">storefront</span>
                          <span className="line-clamp-1">{group.storeName}</span>
                        </span>
                        {appliedVoucher && (
                          <span className="text-[10px] font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full">
                            -{Number(appliedVoucher.discount).toLocaleString("vi-VN")}đ
                          </span>
                        )}
                      </div>

                      <div className="space-y-2">
                        {group.items.map((item: any) => (
                          <Link
                            key={item.id}
                            href={`/book/${item.bookId || item.id}`}
                            className="flex items-center justify-between gap-3 text-xs p-2 rounded-lg hover:bg-white transition-all group cursor-pointer border border-transparent hover:border-slate-200/60"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div
                                className="w-12 h-16 shrink-0 rounded-lg overflow-hidden border border-slate-200/80 shadow-2xs bg-slate-100"
                                style={{ width: '48px', height: '64px', minWidth: '48px', maxWidth: '48px', maxHeight: '64px' }}
                              >
                                <BookCover
                                  className="w-full h-full object-cover"
                                  title={item.title}
                                  src={item.cover}
                                />
                              </div>
                              <div className="min-w-0">
                                <span className="font-semibold text-xs sm:text-[13px] text-slate-900 line-clamp-2 block group-hover:text-[#006953] transition-colors leading-snug">
                                  {item.title}
                                </span>
                                <div className="flex items-center gap-1.5 flex-wrap mt-1">
                                  <span className="text-[11px] text-slate-500 font-medium">
                                    SL: {item.quantity} · {item.format}
                                  </span>
                                  {serverUnitPrices.get(item.bookId)?.isFlashSale && (
                                    <span className="text-[9.5px] font-bold text-rose-600 bg-rose-50 px-1.5 py-0.2 rounded border border-rose-200/60">
                                      Flash Sale
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                            <span className="font-bold text-xs sm:text-[13px] text-slate-900 shrink-0">
                              {(
                                (serverUnitPrices.get(item.bookId)?.unitPrice ||
                                  item.price) * item.quantity
                              ).toLocaleString("vi-VN")}
                              đ
                            </span>
                          </Link>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Shopee-style Voucher Section */}
              <div className="pt-3 border-t border-slate-100">
                <div
                  onClick={() => setShowVoucherDrawer((prev) => !prev)}
                  className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-between cursor-pointer hover:bg-amber-500/15 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-amber-600 text-lg">
                      confirmation_number
                    </span>
                    <span className="font-bold text-xs sm:text-sm text-amber-950 dark:text-amber-200">
                      HUKI Voucher
                    </span>
                  </div>
                  <div className="flex items-center gap-1 text-xs">
                    {appliedPlatformVoucher ? (
                      <span className="font-bold text-emerald-600 bg-emerald-100 dark:bg-emerald-950/60 px-2 py-0.5 rounded-full text-xs">
                        -{appliedPlatformVoucher?.discount?.toLocaleString("vi-VN")}đ
                      </span>
                    ) : (
                      <span className="text-slate-500 text-xs font-medium flex items-center gap-0.5">
                        Chọn mã{" "}
                        <span className="material-symbols-outlined text-base">
                          chevron_right
                        </span>
                      </span>
                    )}
                  </div>
                </div>

                {/* Inline Voucher Selector Accordion */}
                {showVoucherDrawer && (
                  <div className="mt-2 p-2.5 rounded-lg bg-[var(--theme-background,#F2FBF9)]/70 border border-[var(--theme-border,#e8e5df)] space-y-2 animate-in fade-in duration-200 text-xs">
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        placeholder="Nhập mã voucher..."
                        value={voucherCodeInput}
                        onChange={(e) => {
                          setVoucherCodeInput(e.target.value.toUpperCase());
                          setVoucherError("");
                        }}
                        className="flex-1 px-2.5 py-1 rounded-md border border-[var(--theme-border,#e8e5df)] bg-[var(--theme-surface,#ffffff)] text-xs uppercase font-bold focus:outline-none focus:border-[var(--theme-primary,#003B2B)]"
                      />
                      <button
                        type="button"
                        onClick={handleApplyManualCode}
                        className="px-2.5 py-1 rounded-md bg-[var(--theme-primary,#003B2B)] text-white text-[11px] font-bold hover:opacity-90 cursor-pointer"
                      >
                        Áp Dụng
                      </button>
                    </div>

                    {voucherError && (
                      <div className="p-2 bg-red-50 border border-red-200 rounded-lg text-[11px] text-red-600 font-medium flex items-start gap-1.5">
                        <span className="material-symbols-outlined text-[15px] text-red-500 shrink-0 mt-0.5">
                          error
                        </span>
                        <div>
                          <p>{voucherError}</p>
                          <Link
                            href="/vouchers"
                            target="_blank"
                            className="text-[#003B2B] font-bold hover:underline inline-flex items-center gap-0.5 mt-0.5"
                          >
                            <span>Mở Kho Voucher để lưu mã vào Ví &rarr;</span>
                          </Link>
                        </div>
                      </div>
                    )}

                    {/* 1. Mã toàn sàn HUKI */}
                    <div className="space-y-1">
                      <span className="text-[10px] font-bold text-[var(--theme-text-muted,#49454f)] block flex items-center justify-between">
                        <span>Voucher Sàn HUKI:</span>
                        {appliedPlatformVoucher && (
                          <button
                            type="button"
                            onClick={handleRemovePlatformVoucher}
                            className="text-red-500 hover:underline text-[9.5px] cursor-pointer"
                          >
                            Bỏ chọn
                          </button>
                        )}
                      </span>
                      {availableVouchers.platform.length > 0 ? (
                        <>
                          <div className={showAllPlatformVouchers ? "space-y-1.5 max-h-60 overflow-y-auto pr-1" : "space-y-1.5"}>
                            {(showAllPlatformVouchers ? availableVouchers.platform : availableVouchers.platform.slice(0, 3)).map((v: any) => {
                              const isSelected = appliedPlatformVoucher?.code === v.code;
                              const isEligible = rawSubtotal >= (v.minOrderAmount || 0);
                              const isExpanded = expandedVoucherCode === v.code;

                              return (
                                <div
                                  key={v.code}
                                  className={`rounded-lg border transition-all text-xs overflow-hidden ${isSelected
                                    ? "border-[var(--theme-primary,#003B2B)] bg-[var(--theme-primary,#003B2B)]/10 font-bold"
                                    : isEligible
                                      ? "border-[var(--theme-border,#e8e5df)] bg-[var(--theme-surface,#ffffff)] hover:border-[var(--theme-primary,#003B2B)]/50"
                                      : "opacity-40 cursor-not-allowed bg-black/5"
                                    }`}
                                >
                                  <div className="p-2 flex items-center justify-between gap-2">
                                    <div className="flex-1 min-w-0">
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="font-bold text-[11.5px] text-[var(--theme-primary,#003B2B)]">
                                          {v.code}
                                        </span>
                                        <span className="text-[10px] text-[var(--theme-text-muted,#49454f)] font-medium">
                                          ({v.type === "PERCENTAGE" ? `Giảm ${v.value}%` : `Giảm ${v.value?.toLocaleString("vi-VN")}đ`})
                                        </span>
                                        {v.applicableFormat === "DIGITAL" && (
                                          <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                                            Chỉ Ebook
                                          </span>
                                        )}
                                        {v.applicableFormat === "PHYSICAL" && (
                                          <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 border border-amber-200">
                                            Chỉ Sách Giấy
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1 shrink-0">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setExpandedVoucherCode(isExpanded ? null : v.code);
                                        }}
                                        className="px-1.5 py-0.5 rounded text-[9.5px] text-slate-500 hover:text-slate-800 hover:bg-slate-100 flex items-center gap-0.5 cursor-pointer font-normal"
                                        title="Xem chi tiết điều kiện áp dụng"
                                      >
                                        <span>Điều kiện</span>
                                        <span className="material-symbols-outlined text-[13px]">
                                          {isExpanded ? "expand_less" : "expand_more"}
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        disabled={!isEligible}
                                        onClick={() => isEligible && handleApplyPlatformVoucher(v)}
                                        className={`px-2 py-1 rounded text-[10px] font-bold cursor-pointer transition-all ${isSelected
                                          ? "bg-emerald-600 text-white"
                                          : "bg-[var(--theme-primary,#003B2B)] text-white hover:opacity-90"
                                          }`}
                                      >
                                        {isSelected ? "Đang dùng" : "Dùng"}
                                      </button>
                                    </div>
                                  </div>

                                  {/* Accordion Điều Kiện Chi Tiết */}
                                  {isExpanded && (
                                    <div className="px-2.5 py-2 bg-slate-50/90 border-t border-slate-200/70 text-[10.5px] text-slate-600 space-y-1 animate-in fade-in duration-150">
                                      <div className="flex items-center gap-1.5 font-medium">
                                        <span className="material-symbols-outlined text-[13px] text-emerald-600">shopping_bag</span>
                                        <span>Đơn tối thiểu: <strong>{Number(v.minOrderAmount || 0).toLocaleString("vi-VN")}đ</strong></span>
                                      </div>
                                      {v.maxDiscountAmount && (
                                        <div className="flex items-center gap-1.5">
                                          <span className="material-symbols-outlined text-[13px] text-blue-600">savings</span>
                                          <span>Giảm tối đa: <strong>{Number(v.maxDiscountAmount).toLocaleString("vi-VN")}đ</strong></span>
                                        </div>
                                      )}
                                      <div className="flex items-center gap-1.5">
                                        <span className="material-symbols-outlined text-[13px] text-purple-600">public</span>
                                        <span>Đối tượng: <strong>Mọi khách hàng trên sàn HUKI</strong></span>
                                      </div>
                                      {v.expiresAt && (
                                        <div className="flex items-center gap-1.5 text-slate-400">
                                          <span className="material-symbols-outlined text-[13px]">schedule</span>
                                          <span>HSD: {new Date(v.expiresAt).toLocaleDateString("vi-VN")}</span>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                          {availableVouchers.platform.length > 3 && (
                            <button
                              type="button"
                              onClick={() => setShowAllPlatformVouchers((prev) => !prev)}
                              className="w-full py-1 text-center text-[10.5px] font-bold text-[var(--theme-primary,#003B2B)] hover:underline flex items-center justify-center gap-0.5 cursor-pointer mt-1"
                            >
                              <span>{showAllPlatformVouchers ? "Thu gọn bớt" : `Xem tất cả ${availableVouchers.platform.length} voucher sàn`}</span>
                              <span className="material-symbols-outlined text-[14px]">
                                {showAllPlatformVouchers ? "expand_less" : "expand_more"}
                              </span>
                            </button>
                          )}
                        </>
                      ) : (
                        <p className="text-[10px] text-[var(--theme-text-muted,#49454f)] italic">
                          Không có voucher sàn khả dụng
                        </p>
                      )}
                    </div>

                    {/* 2. Voucher riêng của từng Gian Hàng (Store Vouchers) */}
                    <div className="space-y-1 pt-2 border-t border-[var(--theme-border,#e8e5df)]/50">
                      <span className="text-[10px] font-bold text-amber-900 dark:text-amber-200 block">
                        Voucher Của Gian Hàng:
                      </span>
                      {(() => {
                        const groupsWithVouchers = storeGroups
                          .map((group) => {
                            const seenCodes = new Set<string>();
                            const storeVList: any[] = [];

                            // Look up vouchers matching canonicalId or any allIds
                            const candidateKeys = [group.canonicalId, ...Array.from(group.allIds)];
                            candidateKeys.forEach((key) => {
                              const list = availableVouchers.stores[key];
                              if (Array.isArray(list)) {
                                list.forEach((v) => {
                                  if (v?.code && !seenCodes.has(v.code)) {
                                    seenCodes.add(v.code);
                                    storeVList.push(v);
                                  }
                                });
                              }
                            });

                            return { group, storeVList };
                          })
                          .filter((item) => item.storeVList.length > 0);

                        if (groupsWithVouchers.length === 0) {
                          return (
                            <p className="text-[10px] text-[var(--theme-text-muted,#49454f)] italic">
                              Không có voucher gian hàng khả dụng
                            </p>
                          );
                        }

                        return (
                          <div className="space-y-2">
                            {groupsWithVouchers.map(({ group, storeVList }) => {
                              const sId = group.canonicalId;
                              const storeSubtotal = group.subtotal;
                              const appliedForThisStore = appliedStoreVouchers[sId];
                              const isExpandedStore = Boolean(showAllStoreVouchers[sId]);
                              const displayedStoreVouchers = isExpandedStore
                                ? storeVList
                                : storeVList.slice(0, 3);
                              const storeDisplayName = group.storeName;

                              return (
                                <div key={sId} className="p-2 rounded-lg bg-amber-500/5 border border-amber-500/20 space-y-1.5">
                                  <div className="flex items-center justify-between text-[10.5px]">
                                    <span className="font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1">
                                      <span className="material-symbols-outlined text-[14px] text-amber-600">storefront</span>
                                      <span>{storeDisplayName}</span>
                                      <span className="text-[10px] text-slate-500 font-normal">
                                        ({storeSubtotal.toLocaleString("vi-VN")}đ)
                                      </span>
                                    </span>
                                    {appliedForThisStore && (
                                      <button
                                        type="button"
                                        onClick={() => handleRemoveStoreVoucher(sId)}
                                        className="text-red-500 hover:underline text-[9.5px] cursor-pointer"
                                      >
                                        Bỏ chọn
                                      </button>
                                    )}
                                  </div>
                                  <div className={isExpandedStore ? "space-y-1.5 max-h-60 overflow-y-auto pr-1" : "space-y-1.5"}>
                                    {displayedStoreVouchers.map((sv: any) => {
                                      const isSelected = appliedForThisStore?.code === sv.code;
                                      const isExpanded = expandedVoucherCode === sv.code;
                                      const isEligible = storeSubtotal >= (sv.minOrderAmount || 0);

                                      let audienceLabel = "Tất cả khách hàng";
                                      let audienceIcon = "public";
                                      if (sv.targetAudience === "FOLLOWERS_ONLY") {
                                        if (sv.minFollowDays >= 365) {
                                          audienceLabel = "Tri Ân Kim Cương (Theo dõi ≥ 1 năm)";
                                          audienceIcon = "diamond";
                                        } else if (sv.minFollowDays >= 90) {
                                          audienceLabel = "Fan Vàng (Theo dõi ≥ 90 ngày)";
                                          audienceIcon = "workspace_premium";
                                        } else if (sv.minFollowDays >= 30) {
                                          audienceLabel = "Fan Bạc (Theo dõi ≥ 30 ngày)";
                                          audienceIcon = "military_tech";
                                        } else {
                                          audienceLabel = "Người theo dõi gian hàng";
                                          audienceIcon = "favorite";
                                        }
                                      } else if (sv.targetAudience === "NEW_CUSTOMERS_ONLY") {
                                        audienceLabel = "🆕 Khách hàng mới (Đơn hàng đầu tiên)";
                                        audienceIcon = "person_add";
                                      }

                                      return (
                                        <div
                                          key={`${sId}-${sv.id || sv.code}`}
                                          className={`rounded-lg border transition-all text-xs overflow-hidden ${isSelected
                                            ? "border-amber-600 bg-amber-500/15 font-bold"
                                            : isEligible
                                              ? "border-[var(--theme-border,#e8e5df)] bg-[var(--theme-surface,#ffffff)] hover:border-amber-500/50"
                                              : "opacity-40 cursor-not-allowed bg-black/5"
                                            }`}
                                        >
                                          <div className="p-2 flex items-center justify-between gap-2">
                                            <div className="flex-1 min-w-0">
                                              <div className="flex items-center gap-1.5 flex-wrap">
                                                <span className="font-bold text-[11.5px] text-amber-800 dark:text-amber-300 font-mono">
                                                  {sv.code}
                                                </span>
                                                <span className="text-[10px] text-[var(--theme-text-muted,#49454f)] font-medium">
                                                  ({sv.type === "PERCENTAGE" ? `Giảm ${sv.value}%` : `Giảm ${Number(sv.value).toLocaleString("vi-VN")}đ`})
                                                </span>
                                                {sv.applicableFormat === "DIGITAL" && (
                                                  <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                                                    Chỉ Ebook
                                                  </span>
                                                )}
                                                {sv.applicableFormat === "PHYSICAL" && (
                                                  <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 border border-amber-200">
                                                    Chỉ Sách Giấy
                                                  </span>
                                                )}
                                              </div>
                                            </div>
                                            <div className="flex items-center gap-1 shrink-0">
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setExpandedVoucherCode(isExpanded ? null : sv.code);
                                                }}
                                                className="px-1.5 py-0.5 rounded text-[9.5px] text-slate-500 hover:text-slate-800 hover:bg-slate-100 flex items-center gap-0.5 cursor-pointer font-normal"
                                                title="Xem chi tiết điều kiện áp dụng"
                                              >
                                                <span>Điều kiện</span>
                                                <span className="material-symbols-outlined text-[13px]">
                                                  {isExpanded ? "expand_less" : "expand_more"}
                                                </span>
                                              </button>
                                              <button
                                                type="button"
                                                disabled={!isEligible}
                                                onClick={() => isEligible && handleApplyStoreVoucher(sId, sv)}
                                                className={`px-2 py-1 rounded text-[10px] font-bold cursor-pointer transition-all ${isSelected
                                                  ? "bg-[#003b2b] text-white"
                                                  : isEligible
                                                    ? "bg-[#003b2b] text-white hover:bg-[#00241a]"
                                                    : "bg-gray-300 text-gray-500 cursor-not-allowed"
                                                  }`}
                                                aria-label="Áp dụng mã giảm giá"
                                              >
                                                {isSelected ? "Đang dùng" : isEligible ? "Áp dụng" : "Chưa đủ ĐK"}
                                              </button>
                                            </div>
                                          </div>

                                          {/* Accordion Điều Kiện Chi Tiết */}
                                          {isExpanded && (
                                            <div className="px-2.5 py-2 bg-amber-50/50 border-t border-amber-200/50 text-[10.5px] text-slate-700 space-y-1 animate-in fade-in duration-150">
                                              <div className="flex items-center gap-1.5">
                                                <span className="material-symbols-outlined text-[13px] text-emerald-600">shopping_bag</span>
                                                <span>Đơn tối thiểu: <strong>{Number(sv.minOrderAmount || 0).toLocaleString("vi-VN")}đ</strong></span>
                                              </div>
                                              {sv.maxDiscountAmount && (
                                                <div className="flex items-center gap-1.5">
                                                  <span className="material-symbols-outlined text-[13px] text-blue-600">savings</span>
                                                  <span>Giảm tối đa: <strong>{Number(sv.maxDiscountAmount).toLocaleString("vi-VN")}đ</strong></span>
                                                </div>
                                              )}
                                              <div className="flex items-center gap-1.5 font-medium">
                                                <span className="material-symbols-outlined text-[13px] text-pink-600">{audienceIcon}</span>
                                                <span>Đối tượng: <strong className="text-pink-800">{audienceLabel}</strong></span>
                                              </div>
                                              {sv.expiresAt && (
                                                <div className="flex items-center gap-1.5 text-slate-400">
                                                  <span className="material-symbols-outlined text-[13px]">schedule</span>
                                                  <span>HSD: {new Date(sv.expiresAt).toLocaleDateString("vi-VN")}</span>
                                                </div>
                                              )}
                                            </div>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                                  {storeVList.length > 3 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setShowAllStoreVouchers((prev) => ({
                                          ...prev,
                                          [sId]: !prev[sId],
                                        }))
                                      }
                                      className="w-full py-1 text-center text-[10.5px] font-bold text-amber-800 dark:text-amber-300 hover:underline flex items-center justify-center gap-0.5 cursor-pointer mt-1"
                                    >
                                      <span>{isExpandedStore ? "Thu gọn bớt" : `Xem tất cả ${storeVList.length} voucher shop`}</span>
                                      <span className="material-symbols-outlined text-[14px]">
                                        {isExpandedStore ? "expand_less" : "expand_more"}
                                      </span>
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        );
                      })()}
                    </div>

                    {/* 3. Mã Miễn Phí Vận Chuyển (Freeship) */}
                    {hasPhysicalItems && availableVouchers.shipping.length > 0 && (
                      <div className="space-y-1 pt-2 border-t border-[var(--theme-border,#e8e5df)]/50">
                        <span className="text-[10px] font-bold text-teal-800 dark:text-teal-300 block flex items-center justify-between">
                          <span>Mã Miễn Phí Vận Chuyển (Freeship):</span>
                          {appliedShippingVoucher && (
                            <button
                              type="button"
                              onClick={handleRemoveShippingVoucher}
                              className="text-red-500 hover:underline text-[9.5px] cursor-pointer"
                            >
                              Bỏ chọn
                            </button>
                          )}
                        </span>
                        <div className={showAllShippingVouchers ? "space-y-1.5 max-h-60 overflow-y-auto pr-1" : "space-y-1.5"}>
                          {(showAllShippingVouchers ? availableVouchers.shipping : availableVouchers.shipping.slice(0, 3)).map((fv: any) => {
                            const isSelected = appliedShippingVoucher?.code === fv.code;
                            const isExpanded = expandedVoucherCode === fv.code;

                            return (
                              <div
                                key={fv.code}
                                className={`rounded-lg border transition-all text-xs overflow-hidden ${isSelected
                                  ? "border-teal-600 bg-teal-500/15 font-bold"
                                  : "border-[var(--theme-border,#e8e5df)] bg-[var(--theme-surface,#ffffff)] hover:border-teal-500/50"
                                  }`}
                              >
                                <div className="p-2 flex items-center justify-between gap-2">
                                  <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="font-bold text-[11.5px] text-teal-700 dark:text-teal-300 font-mono">
                                        {fv.code}
                                      </span>
                                      <span className="text-[10px] text-[var(--theme-text-muted,#49454f)] font-medium">
                                        (Freeship tối đa {Number(fv.value || 30000).toLocaleString("vi-VN")}đ)
                                      </span>
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setExpandedVoucherCode(isExpanded ? null : fv.code);
                                      }}
                                      className="px-1.5 py-0.5 rounded text-[9.5px] text-slate-500 hover:text-slate-800 hover:bg-slate-100 flex items-center gap-0.5 cursor-pointer font-normal"
                                      title="Xem chi tiết điều kiện áp dụng"
                                    >
                                      <span>Điều kiện</span>
                                      <span className="material-symbols-outlined text-[13px]">
                                        {isExpanded ? "expand_less" : "expand_more"}
                                      </span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleApplyShippingVoucher(fv)}
                                      className={`px-2 py-1 rounded text-[10px] font-bold cursor-pointer transition-all ${isSelected
                                        ? "bg-teal-600 text-white"
                                        : "bg-teal-700 text-white hover:bg-teal-800"
                                        }`}
                                    >
                                      {isSelected ? "Đang dùng" : "Áp dụng"}
                                    </button>
                                  </div>
                                </div>

                                {isExpanded && (
                                  <div className="px-2.5 py-2 bg-teal-50/50 border-t border-teal-200/50 text-[10.5px] text-slate-700 space-y-1 animate-in fade-in duration-150">
                                    <div className="flex items-center gap-1.5 font-medium">
                                      <span className="material-symbols-outlined text-[13px] text-emerald-600">local_shipping</span>
                                      <span>Đơn tối thiểu: <strong>{Number(fv.minOrderAmount || 0).toLocaleString("vi-VN")}đ</strong></span>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                      <span className="material-symbols-outlined text-[13px] text-teal-600">public</span>
                                      <span>Phạm vi: <strong>Toàn quốc (Sách giấy / Vật lý)</strong></span>
                                    </div>
                                    {fv.expiresAt && (
                                      <div className="flex items-center gap-1.5 text-slate-400">
                                        <span className="material-symbols-outlined text-[13px]">schedule</span>
                                        <span>HSD: {new Date(fv.expiresAt).toLocaleDateString("vi-VN")}</span>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                        {availableVouchers.shipping.length > 3 && (
                          <button
                            type="button"
                            onClick={() => setShowAllShippingVouchers((prev) => !prev)}
                            className="w-full py-1 text-center text-[10.5px] font-bold text-teal-800 dark:text-teal-300 hover:underline flex items-center justify-center gap-0.5 cursor-pointer mt-1"
                          >
                            <span>{showAllShippingVouchers ? "Thu gọn bớt" : `Xem tất cả ${availableVouchers.shipping.length} mã freeship`}</span>
                            <span className="material-symbols-outlined text-[14px]">
                              {showAllShippingVouchers ? "expand_less" : "expand_more"}
                            </span>
                          </button>
                        )}
                      </div>
                    )}

                    {/* Bottom link to full vouchers center */}
                    <div className="pt-2 text-center border-t border-[var(--theme-border,#e8e5df)]/60 mt-2">
                      <Link
                        href="/vouchers"
                        target="_blank"
                        className="text-[11px] text-[#003B2B] font-bold hover:underline inline-flex items-center gap-1"
                      >
                        <span>Mở Kho Voucher để lưu thêm mã mới vào Ví</span>
                        <span className="material-symbols-outlined text-[14px]">open_in_new</span>
                      </Link>
                    </div>
                  </div>
                )}
              </div>

              {/* Price Breakdown - Rành mạch, rõ ràng từng dòng */}
              <div className="pt-3 border-t border-slate-100 space-y-2.5 text-xs sm:text-sm text-slate-600">
                {/* 1. Tạm tính */}
                <div className="flex justify-between items-center">
                  <span>Tạm tính ({checkedItems.length} sản phẩm):</span>
                  <span className="font-semibold text-slate-900">
                    {(checkoutPreview?.itemSubtotal ?? rawSubtotal).toLocaleString("vi-VN")}đ
                  </span>
                </div>

                {/* 2. Voucher Sàn HUKI */}
                {appliedPlatformVoucher && (
                  <div className="flex justify-between items-center text-emerald-600 dark:text-emerald-400">
                    <span className="flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-base">confirmation_number</span>
                      <span>Voucher Sàn ({appliedPlatformVoucher.code}):</span>
                    </span>
                    <span className="font-bold font-mono">
                      -{Number(effectivePlatformDiscount || appliedPlatformVoucher.discount || 0).toLocaleString("vi-VN")}đ
                    </span>
                  </div>
                )}

                {/* 3. Voucher của Gian Hàng */}
                {Object.entries(appliedStoreVouchers).map(([sId, sv]: [string, any]) => (
                  <div key={`${sId}-${sv.code}`} className="flex justify-between items-center text-amber-700 dark:text-amber-300">
                    <span className="flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-base">storefront</span>
                      <span>Voucher Shop ({sv.code}):</span>
                    </span>
                    <span className="font-bold font-mono">
                      -{Number(sv.discount || 0).toLocaleString("vi-VN")}đ
                    </span>
                  </div>
                ))}

                {/* 4. Phí vận chuyển */}
                <div className="flex justify-between items-center">
                  <span className="flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-base">local_shipping</span>
                    <span>Phí vận chuyển:</span>
                  </span>
                  <span className="font-semibold text-slate-900">
                    {effectiveShippingFee === 0 && effectiveHasPhysical ? (
                      <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                        MIỄN PHÍ
                      </span>
                    ) : (
                      `${effectiveShippingFee.toLocaleString("vi-VN")}đ`
                    )}
                  </span>
                </div>

                {/* 5. Giảm giá vận chuyển (Mã Freeship) */}
                {appliedShippingVoucher && effectiveShippingDiscount > 0 && (
                  <div className="flex justify-between items-center text-teal-600 dark:text-teal-400">
                    <span className="flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-base">local_shipping</span>
                      <span>Mã Freeship ({appliedShippingVoucher.code}):</span>
                    </span>
                    <span className="font-bold font-mono">
                      -{effectiveShippingDiscount.toLocaleString("vi-VN")}đ
                    </span>
                  </div>
                )}
              </div>

              {/* Total & Submit Button */}
              <div className="pt-3 border-t border-slate-200 flex items-baseline justify-between">
                <span className="font-bold text-sm text-slate-900">
                  Tổng cộng:
                </span>
                <span className="text-2xl font-black text-[#006953]">
                  {calculatedGrandTotal.toLocaleString("vi-VN")}đ
                </span>
              </div>

              {hasSuspendedItem && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-start gap-2">
                  <span className="material-symbols-outlined text-[18px] text-rose-600 shrink-0 mt-0.5">lock</span>
                  <span>
                    Có tác phẩm trong đơn hàng vừa bị Ban Quản Trị tạm khóa lưu hành. Vui lòng{" "}
                    <Link href="/cart" className="font-bold underline text-rose-900">
                      quay lại giỏ hàng
                    </Link>{" "}
                    để bỏ chọn trước khi đặt hàng.
                  </span>
                </div>
              )}

              <button
                onClick={handlePlaceOrder}
                disabled={isSubmitting || checkedItems.length === 0 || hasSuspendedItem}
                className="w-full h-12 bg-[#006953] hover:bg-[#005241] text-white rounded-xl font-bold text-sm shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer active:scale-[0.99]"
              >
                {isSubmitting ? (
                  <>
                    <span className="material-symbols-outlined text-lg animate-spin">
                      progress_activity
                    </span>
                    Đang Xử Lý Đơn Hàng...
                  </>
                ) : (
                  <>
                    <span className="material-symbols-outlined text-lg">
                      lock
                    </span>
                    Hoàn Tất Đặt Hàng ({checkedItems.length})
                  </>
                )}
              </button>

              <p className="text-[10px] text-[var(--theme-text-muted,#49454f)] text-center leading-normal">
                Nhấn &quot;Hoàn Tất Đặt Hàng&quot; đồng nghĩa bạn đồng ý với{" "}
                <Link
                  href="/policy/terms"
                  target="_blank"
                  className="text-[var(--theme-primary,#003B2B)] underline font-medium hover:opacity-80"
                >
                  Điều khoản giao dịch HUKI
                </Link>
                {effectiveHasPhysical && (
                  <>
                    {", "}
                    <Link
                      href="/policy/returns"
                      target="_blank"
                      className="text-[var(--theme-primary,#003B2B)] underline font-medium hover:opacity-80"
                    >
                      Chính sách đổi trả 7 ngày
                    </Link>
                  </>
                )}
                {cartItems.some((i: any) => i.isDigital || i.type === 'ebook') && (
                  <>
                    {", "}
                    <Link
                      href="/policy/drm-copyright"
                      target="_blank"
                      className="text-[var(--theme-primary,#003B2B)] underline font-medium hover:opacity-80"
                    >
                      Bản quyền số DRM
                    </Link>
                  </>
                )}
                .
              </p>
            </div>
          </div>
        </div>
      </main>

      {/* Distraction-Free Minimalist Trust Footer */}
      <footer className="bg-[var(--theme-surface,#ffffff)] border-t border-[var(--theme-border,#e8e5df)] py-3 px-3 text-[11px] text-[var(--theme-text-muted,#49454f)] mt-auto">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row items-center justify-between gap-2 text-center md:text-left">
          <div className="flex flex-wrap items-center justify-center md:justify-start gap-4 font-medium text-[var(--theme-text,#1c1b1f)]">
            <Link href="/policy/payment-escrow" target="_blank" className="flex items-center gap-1 hover:text-[var(--theme-primary,#003B2B)] transition">
              <span className="material-symbols-outlined text-[var(--theme-secondary,#006d4e)] text-[15px]">verified_user</span>
              Bảo mật SSL &amp; Escrow
            </Link>
            <Link href="/policy/drm-copyright" target="_blank" className="flex items-center gap-1 hover:text-[var(--theme-primary,#003B2B)] transition">
              <span className="material-symbols-outlined text-[var(--theme-secondary,#006d4e)] text-[15px]">auto_stories</span>
              Bản quyền 100%
            </Link>
            <Link href="/policy/returns" target="_blank" className="flex items-center gap-1 hover:text-[var(--theme-primary,#003B2B)] transition">
              <span className="material-symbols-outlined text-[var(--theme-secondary,#006d4e)] text-[15px]">cached</span>
              Đổi trả 7 ngày
            </Link>
          </div>

          <div className="text-[10.5px] text-[var(--theme-text-muted,#49454f)]">
            © 2026 HUKI Ebook Platform.
          </div>
        </div>
      </footer>

      {/* Payment Countdown Modal for PayOS */}
      <PaymentCountdownModal
        isOpen={showPaymentModal}
        onClose={() => {
          clearCart();
          setShowPaymentModal(false);
          if (currentOrderId && !String(currentOrderId).startsWith("ord-")) {
            router.push(`/orders/${currentOrderId}`);
          }
        }}
        orderId={currentOrderId || undefined}
        orderCode={currentOrderCode || undefined}
        grandTotal={currentOrderGrandTotal}
        paymentData={activePaymentData}
        onSuccess={(completedOrder: any) => {
          clearCart();
          setShowPaymentModal(false);
          router.push(
            `/order-success?orderId=${completedOrder.id}&code=${completedOrder.code}&paymentMethod=ONLINE_PAYMENT`
          );
        }}
      />
    </div>
  );
}
