# 📝 GHI CHÚ KIỂM TRA ONBOARDING & ĐỐI SOÁT LOCAL VS UAT (09/12/2026)

---

## 1. Các điểm không khớp trong luồng Onboarding người dùng

### 1.1. `/auth/me` không trả về `hasCompletedOnboarding` và `profile` (lệch trạng thái khi reload)
- **Backend:** [`JwtStrategy.validate`](file:///e:/HuKi/platform/apps/identity-service/src/modules/auth/strategies/jwt.strategy.ts#L50-L61) chỉ trả về `id, email, role, fullName, status, avatar, sessionId, isPendingDeletion, deletionScheduledAt, remainingDays` — **thiếu `hasCompletedOnboarding`** và `onboardingPreferences`. Endpoint `GET /auth/me` tại [`auth.controller.ts`](file:///e:/HuKi/platform/apps/identity-service/src/modules/auth/auth.controller.ts#L341-L352) trả thẳng object này.
- **Frontend:** Khi tải lại trang, `initAuth()` trong [`AuthContext.tsx`](file:///e:/HuKi/web/src/ui/context/AuthContext.tsx#L193-L201) gọi `authApi.getMe()` rồi ghi đè `user` và `localStorage` (`huki_user`). Hệ quả là `user.hasCompletedOnboarding` bị mất (`undefined`), khiến user đã onboarding nếu vào `/onboarding` sẽ không được redirect về trang chủ theo check tại [`onboarding/page.tsx`](file:///e:/HuKi/web/src/app/onboarding/page.tsx#L39-L41).

### 1.2. Google Login ghi đè `hasCompletedOnboarding` từ DB bằng `!isNewUser`
- **Backend:** Trong [`auth.service.ts`](file:///e:/HuKi/platform/apps/identity-service/src/modules/auth/auth.service.ts#L567-L575), `loginWithGoogle` trả về `hasCompletedOnboarding: !isNewUser`, ghi đè giá trị `hasCompletedOnboarding` thật trong DB từ `sanitizeUser(user)`. Nếu user Google mới thoát ra chưa hoàn tất onboarding, lần đăng nhập thứ 2 (`isNewUser = false`) sẽ bị ép thành `hasCompletedOnboarding: true`.
- **Frontend:** [`useGoogleAuth.ts`](file:///e:/HuKi/web/src/hooks/useGoogleAuth.ts#L126-L138) chỉ redirect `/onboarding` khi `isNewUser && !hasFinishedOnboarding && !userLocalCompleted`, đồng thời đọc key `huki_onboarding_completed_${res.user.id}` không được ghi ở đâu (trong khi [`onboarding/page.tsx`](file:///e:/HuKi/web/src/app/onboarding/page.tsx#L32) chỉ xóa `huki_onboarding_completed`).

### 1.3. Lưu xong Onboarding nhưng `personalizationService` không đọc được sở thích
- Trong [`AuthContext.tsx`](file:///e:/HuKi/web/src/ui/context/AuthContext.tsx#L456-L474), `completeOnboarding()` cập nhật React state `user.profile` nhưng **không gọi `tokenStorage.setUserSession(...)`** để cập nhật `huki_user` trong `localStorage`, đồng thời xóa `huki_onboarding_preferences`.
- [`personalizationService.ts`](file:///e:/HuKi/web/src/ui/services/personalizationService.ts#L58-L80) chỉ đọc sở thích từ `localStorage` (`huki_onboarding_preferences` hoặc `huki_user.profile`), và backend `login` / `/auth/me` cũng không gắn `profile` vào `user`. Do đó `useForYouBooks` không nhận được sở thích onboarding.
- Ngoài ra, nếu fallback sang `favoriteGenres` (chứa ID như `self_help`, `biz_finance`, `tech_ai` từ [`onboardingData.ts`](file:///e:/HuKi/web/src/ui/components/onboarding/onboardingData.ts#L47-L86)), hàm so khớp tại [`personalizationService.ts`](file:///e:/HuKi/web/src/ui/services/personalizationService.ts#L242) sẽ không khớp được với tên thể loại tiếng Việt của sách.

### 1.4. Nội dung "Quà chào mừng" không khớp với logic xử lý
- [`OnboardingSidebar.tsx`](file:///e:/HuKi/web/src/ui/components/onboarding/OnboardingSidebar.tsx#L89-L94) hiển thị: *"Voucher **50.000đ** + **100 Xu** khi hoàn tất."*
- [`Step5WelcomeGift.tsx`](file:///e:/HuKi/web/src/ui/components/onboarding/Step5WelcomeGift.tsx#L76-L89) chỉ ghi chung *"Kho Voucher Độc Quyền"* và *"Gợi Ý Sách Thông Minh"*.
- `handleFinish()` trong [`onboarding/page.tsx`](file:///e:/HuKi/web/src/app/onboarding/page.tsx#L195-L214) chỉ gọi `voucherApi.getEligibleFeed()` + `saveVoucher()`, **không có logic cộng 100 Xu**.

### 1.5. Sai lệch nhỏ khác
- **E2E test:** [`web/e2e/onboarding.spec.ts`](file:///e:/HuKi/web/e2e/onboarding.spec.ts#L20) mock `**/api/v1/user/profile` (số ít), trong khi [`userApi.ts`](file:///e:/HuKi/web/src/ui/api/userApi.ts#L60) gọi `/users/profile` (số nhiều).
- **Thời gian đọc:** [`onboarding/page.tsx`](file:///e:/HuKi/web/src/app/onboarding/page.tsx#L61) cho phép type `'FLEXIBLE'`, nhưng `READING_TIME_PREFERENCES` trong [`onboardingData.ts`](file:///e:/HuKi/web/src/ui/components/onboarding/onboardingData.ts#L114-L118) chỉ có `MORNING`, `NOON`, `NIGHT`.

---

## 2. Lệch dữ liệu `/seller/finance` giữa Local và UAT (Ảnh chụp 09/12/2026)

### 2.1. Môi trường Local (`localhost:3100/seller/finance`) — **KHỚP**
- **SỐ DƯ KHẢ DỤNG (VÍ RÚT TIỀN):** `4.742.015đ` (Tổng đã giải ngân: 57 đơn, Đã rút về STK: 1 lệnh).
- **Sổ Cái Biến Động Ví (59):** Dòng mới nhất hiển thị `KHẢ DỤNG SAU` = `4.742.015đ`.
- **Kết luận:** Số dư khả dụng trên thẻ ví **khớp hoàn toàn** với `KHẢ DỤNG SAU` ở dòng mới nhất của Sổ Cái Biến Động Ví.

### 2.2. Môi trường UAT (`huki-uat.duckdns.org/seller/finance`) — **KHÔNG KHỚP**
- **SỐ DƯ KHẢ DỤNG (VÍ RÚT TIỀN):** `6.035.549đ` (Tổng đã giải ngân: 53 đơn, Đã rút về STK: 2 lệnh `2.170.560đ`).
- **Sổ Cái Biến Động Ví (11):** Chỉ có **11** dòng biến động ví; dòng mới nhất (`02/12/2026`) có `KHẢ DỤNG SAU` = `845.000đ` (thấp hơn rất nhiều so với `6.035.549đ` và thiếu phần lớn lịch sử giải ngân của 53 đơn).
- **Kết luận:** Trên UAT, số dư ví (`6.035.549đ`) và Sổ Cái Biến Động Ví (`11` dòng, `KHẢ DỤNG SAU` = `845.000đ`) **không khớp nhau**. (Liên quan đến `BUG-FIN-04` trong [`BUG-FINANCE-DEC-2026.md`](file:///e:/HuKi/BUG-FINANCE-DEC-2026.md#L56) về việc `getStoreWallet` tính/ghi đè `availableBalance` lệch với sổ cái / dữ liệu lịch sử trên UAT).
