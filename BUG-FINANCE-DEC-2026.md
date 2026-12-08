# 📋 DANH MỤC BUG TÀI CHÍNH SELLER & ADMIN (08/12/2026)

> **Tuân thủ quy trình:** [`readme-bug.md`](file:///e:/HuKi/readme-bug.md)  
> **Nhánh làm việc:** `fix/seller-admin-finance-escrow` (tạo từ `main` @ `8c894264`)  
> **Phạm vi:** 6 Bug — Chia 2 Giai đoạn nội bộ (tối đa 3 bug/giai đoạn) theo quy chế phân chặng của `readme-bug.md`.

---

## 🧭 PHÂN CHẶNG THỰC THI

- **Giai đoạn 1 (An toàn — Hiển thị, Đếm số & Query):** `BUG-FIN-01`, `BUG-FIN-02`, `BUG-FIN-03`
- **Giai đoạn 2 (Lõi Dòng Tiền, Sổ Cái, Affiliate & Đối soát DB):** `BUG-FIN-04`, `BUG-FIN-05`, `BUG-FIN-06`

---

## 📌 BƯỚC 1: TIẾP NHẬN & CHUẨN HÓA HỒ SƠ LỖI (5W1H)

### 🟢 GIAI ĐOẠN 1: HIỂN THỊ, ĐẾM SỐ & QUERY (KHÔNG ĐỤNG LÕI DÒNG TIỀN)

#### `BUG-FIN-01`: Trang `/seller/reports` hiển thị `Đã rút về STK: 0đ` dù thực tế đã rút `2.170.560đ`
- **Who (Role):** `SELLER`
- **Where (Route/Screen):** `/seller/reports` ([`web/src/app/seller/reports/page.tsx`](file:///e:/HuKi/web/src/app/seller/reports/page.tsx#L43))
- **What (Expected vs Actual):**
  - *Expected:* Thẻ 3 (`TIỀN KHẢ DỤNG (VÍ RÚT)`) phải hiển thị `Đã rút về STK: 2.170.560đ` (khớp với `/seller/finance` và `/admin/finance`).
  - *Actual:* Hiển thị `Đã rút về STK: 0đ` do `reports/page.tsx` ưu tiên lấy `storeId = user?.business?.id` trước `stores[0].id`, dẫn đến gọi `payoutApi.getStorePayoutRequests(businessId)` và nhận về 0 lệnh rút.
- **Evidence:** Ảnh chụp màn hình `/seller/reports` vs `/seller/finance` & `/admin/finance` ngày 08/12/2026.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận`

#### `BUG-FIN-02`: Lệch số đếm tab lọc và tổng đơn/món trên `/seller/escrow`, `/seller/reports` và `/admin/escrow`
- **Who (Role):** `SELLER`, `PLATFORM_ADMIN`
- **Where (Route/Screen):** `/seller/escrow` ([`web/src/app/seller/escrow/page.tsx`](file:///e:/HuKi/web/src/app/seller/escrow/page.tsx)), `/seller/reports` ([`web/src/app/seller/reports/page.tsx`](file:///e:/HuKi/web/src/app/seller/reports/page.tsx)), `/admin/escrow`
- **What (Expected vs Actual):**
  - *Expected:* Tổng số lượng ở tab `Tất Cả` phải bằng tổng các tab trạng thái con; tổng tiền ký quỹ trên thẻ tổng phải khớp tổng các thẻ thành phần; số đơn theo phương thức thanh toán (`COD + PayOS`) phải khớp tổng số đơn của bảng kê.
  - *Actual:*
    - `/seller/escrow`: `Tất Cả: 75`, nhưng cộng các tab con `0 + 7 + 53 + 4 + 0 = 64` (hụt `11` món ở trạng thái `PENDING`/chờ đóng gói/chờ giải ngân); Thẻ 1 `TỔNG TIỀN ĐANG KÝ QUỸ: 724.420đ (11 đơn)` ≠ Thẻ 2 + Thẻ 3 `0đ + 388.026đ (7 đơn)`.
    - `/seller/reports`: `10 COD + 65 PayOS = 75 đơn`, nhưng tiêu đề bảng & góc phải ghi `78`.
    - `/admin/escrow`: `Tất Cả: 106`, nhưng cộng các tab con `20 + 3 + 4 + 3 + 62 = 92` (hụt `14` món).
- **Evidence:** 3 ảnh chụp màn hình Seller & Admin ngày 08/12/2026.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận`

#### `BUG-FIN-03`: Lỗi hiển thị trạng thái gộp đơn đa shop, thời hạn cấu hình và UUID thô trên Admin
- **Who (Role):** `PLATFORM_ADMIN`
- **Where (Route/Screen):** `/admin/escrow`, `/admin/finance`
- **What (Expected vs Actual):**
  - *Expected:*
    1. Đơn đa shop có nhiều món ở các trạng thái khác nhau (VD `#ORD-MXCYBSYK-E4EA9564` có món `Đã hoàn tiền`, món `Sản phẩm đã hủy`, món `Chờ sàn giải ngân`) không được gắn nhãn gộp `Đã hoàn tiền` gây hiểu nhầm.
    2. Mô tả thời hạn đổi trả trên `/admin/escrow` phải đồng bộ `3 phút` theo `ESCROW_CONFIG` (thay vì `5 phút`).
    3. Cột `GIAN HÀNG` trên `/admin/finance` phải hiển thị tên gian hàng thay vì UUID thô.
- **Evidence:** 2 ảnh chụp màn hình Admin ngày 08/12/2026.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận`

---

### 🔴 GIAI ĐOẠN 2: LÕI DÒNG TIỀN, SỔ CÁI & AFFILIATE (RỦI RO DOMINO CAO)

#### `BUG-FIN-04`: Lệch công thức `affiliateCommission` giữa `settlement.service.ts` (`+35.437đ`) với `getStoreWallet` / Escrow / Reports (`+37.406đ`), làm `getStoreWallet` ghi đè tăng ảo `availableBalance` (`6.035.549đ`)
- **Who (Role):** `SELLER`, `AFFILIATE`, `SYSTEM`
- **Where (Route/Screen):**
  - Backend: [`settlement.service.ts`](file:///e:/HuKi/platform/apps/commerce-service/src/modules/orders/settlement.service.ts#L155-L158), [`wallet.service.ts`](file:///e:/HuKi/platform/apps/commerce-service/src/modules/wallet/wallet.service.ts#L275-L276), `/orders/seller/escrow/items`
  - Frontend: `/seller/escrow`, `/seller/reports`, `/seller/finance`
- **What (Expected vs Actual):**
  - *Expected:* Thực nhận của đơn hàng (sau phí sàn 5% và hoa hồng Affiliate nếu có) phải thống nhất tuyệt đối 100% giữa màn hình Escrow, Báo cáo, Sổ cái ví và `wallet.availableBalance`; màn hình Escrow/Reports phải hiển thị rõ khoản trích hoa hồng Affiliate (nếu có).
  - *Actual:* Trên đơn `#ORD-MXD2AOBM-F1A0000E` (giá `39.375đ`), `settlement.service.ts` trừ phí sàn `1.969đ` và hoa hồng Affiliate `1.969đ` nên ghi vào Sổ cái `+35.437đ`, trong khi `/seller/escrow`, `/seller/reports` và `getStoreWallet` chỉ trừ `1.969đ` (`+37.406đ`). `getStoreWallet` sau đó ghi đè `wallet.availableBalance = 6.035.549đ` lệch với cả Sổ cái (`3.587.045đ`) lẫn `Đã giải ngân (5.590.649đ) - Đã rút (2.170.560đ) = 3.420.089đ`.
- **Evidence:** Ảnh chụp chi tiết đơn `#ORD-MXD2AOBM-F1A0000E` và Sổ cái `/seller/finance` ngày 08/12/2026.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận`

#### `BUG-FIN-05`: Sổ cái `/seller/finance` trộn 2 ví (`storeId` + `businessId`) làm đan xen 2 chuỗi `Khả dụng trước/sau` và bị đứt quãng do ẩn dòng (`BUG-101`)
- **Who (Role):** `SELLER`
- **Where (Route/Screen):** `/seller/finance` (`getTransactions` trong [`wallet.service.ts`](file:///e:/HuKi/platform/apps/commerce-service/src/modules/wallet/wallet.service.ts#L466-L690))
- **What (Expected vs Actual):**
  - *Expected:* Cột `Khả dụng trước` và `Khả dụng sau` trong Sổ cái biến động ví của 1 gian hàng phải liên tục theo đúng chuẩn kế toán (dòng sau nối tiếp `Khả dụng sau` của dòng trước), không trộn 2 ví khác nhau vào cùng 1 chuỗi.
  - *Actual:* Ở khung giờ `02/12/2026 22:46`, Sổ cái đan xen 2 chuỗi số dư hoàn toàn khác nhau (`365.550đ → 841.050đ` và `2.089.275đ → 2.465.819đ`), sau đó nhảy vọt lên `3.411.050đ` rồi `3.587.045đ` do gom nhiều ví (`candidateStoreIds`) và ẩn dòng chưa hoàn tất kiện đa shop/đổi trả (`BUG-101`).
- **Evidence:** Ảnh chụp bảng `Sổ Cái Biến Động Ví (38)` ngày 08/12/2026.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận`

#### `BUG-FIN-06`: Bất nhất dữ liệu quá khứ trong DB (`Wallet`, `WalletTransaction`, `SellerOrder`, `PayoutRequest`) sau khi chuẩn hóa công thức
- **Who (Role):** `SELLER`, `PLATFORM_ADMIN`, `SYSTEM`
- **Where (Route/Screen):** Bảng `Wallet` & `WalletTransaction` (`commerce-service` DB)
- **What (Expected vs Actual):**
  - *Expected:* Sau khi sửa công thức ở `BUG-FIN-04` và `BUG-FIN-05`, số dư `wallet.availableBalance` trong DB phải khớp 100% với tổng thực nhận các đơn đã giải ngân (đã trừ phí sàn + hoa hồng Affiliate + phí ship hoàn) trừ tổng đã rút về STK, và khớp dòng cuối cùng của Sổ cái.
  - *Actual:* Dữ liệu ví hiện tại đang bị ghi đè nhiều lần bởi `getStoreWallet` (không có bút toán đối ứng trong `WalletTransaction`) và tách làm nhiều ví (`storeId`/`businessId`), cần đối soát & chuẩn hóa dữ liệu thật có kiểm soát (không ảnh hưởng luồng đổi trả/rút tiền).
- **Evidence:** Chênh lệch thực tế `6.035.549đ` vs `3.587.045đ` vs `3.420.089đ`.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận`

---

## 📌 BƯỚC 2 — GIAI ĐOẠN 1: PHÂN TÍCH NGUYÊN NHÂN GỐC RỄ 4 TẦNG & MA TRẬN DOMINO (`BUG-FIN-01`, `BUG-FIN-02`, `BUG-FIN-03`)

> **Trạng thái:** Đã khảo sát code thực tế (KHÔNG sửa code).

### 1. `BUG-FIN-01`: `/seller/reports` hiển thị `Đã rút về STK: 0đ`
- **Tầng 1 (Database):** Bảng `PayoutRequest` lưu lệnh rút tiền theo `storeId` (UUID của `Store`, không phải `Business.id`).
- **Tầng 2 (Backend Services):** `payout.controller.ts` / `payout.service.ts` truy vấn `PayoutRequest` theo `storeId` truyền lên từ URL.
- **Tầng 3 (Gateway & Proxy):** Route `/payouts/store/:storeId` forward nguyên tham số `:storeId`.
- **Tầng 4 (Frontend Client):**
  - [`web/src/app/seller/finance/page.tsx`](file:///e:/HuKi/web/src/app/seller/finance/page.tsx#L65) lấy `storeId` ưu tiên `businessDetail?.stores?.[0]?.id` ➔ gọi đúng `storeId` ➔ nhận đủ 2 lệnh rút (`2.170.560đ`).
  - [`web/src/app/seller/reports/page.tsx`](file:///e:/HuKi/web/src/app/seller/reports/page.tsx#L43) lại lấy `storeId = user?.business?.id || activeBusinessId || (user as any)?.storeId` ➔ gửi `businessId` lên API payout ➔ DB không có bản ghi khớp ➔ trả về mảng rỗng (`0đ`).
- **Ma trận Domino:** Thay đổi thứ tự fallback `storeId` ở `reports/page.tsx` (hoặc fetch `businessApi.getMyBusiness()` giống `finance/page.tsx`) **chỉ ảnh hưởng trang `/seller/reports`**, không đụng DB, không ảnh hưởng luồng rút tiền hay đổi trả.

---

### 2. `BUG-FIN-02`: Lệch số đếm tab lọc & tổng đơn/món (`/seller/escrow`, `/seller/reports`, `/admin/escrow`)
- **Tầng 1–3 (DB / BE / Gateway):**
  - [`orders.service.ts` (`sellerListEscrowItems`)](file:///e:/HuKi/platform/apps/commerce-service/src/modules/orders/orders.service.ts#L3744-L3748) trả về `escrowStatus = 'PENDING_CONFIRMATION'` cho các món đang ở trạng thái `PENDING_CONFIRMATION` / `CONFIRMED` / `PREPARING` (chờ đóng gói), bên cạnh `PENDING_PAYMENT`, `HOLDING`, `RELEASED`, `FROZEN`, `REFUNDED`, `CANCELLED`.
- **Tầng 4 (Frontend Client):**
  - **Tại `/seller/escrow`** ([`sellerFinanceEngine.ts`](file:///e:/HuKi/web/src/ui/utils/sellerFinanceEngine.ts#L104-L193) & [`escrow/page.tsx`](file:///e:/HuKi/web/src/app/seller/escrow/page.tsx#L307-L320)):
    - `stats.totalCount` đếm toàn bộ `validItems` (`75` món, bao gồm cả `11` món `PENDING_CONFIRMATION`), nhưng vòng lặp phân loại chỉ tách 4 nhóm (`PENDING_PAYMENT`, `HOLDING`, `RELEASED`, `FROZEN`) ➔ tổng 5 tab con chỉ có `0 + 7 + 53 + 4 + 0 = 64` (hụt `11` món).
    - Thẻ 1 (`TỔNG TIỀN ĐANG KÝ QUỸ: 724.420đ - 11 đơn`) cộng `inTransit (0) + holding (7 = 388.026đ) + frozen (4 = 336.394đ)` nhưng trên 4 thẻ đầu lại không có thẻ hiển thị riêng `Đóng băng (4 đơn)`, khiến người dùng thấy `724.420đ (11 đơn) ≠ 0đ + 388.026đ (7 đơn)`.
  - **Tại `/seller/reports`** ([`reports/page.tsx`](file:///e:/HuKi/web/src/app/seller/reports/page.tsx#L558)):
    - 2 thẻ COD + Chuyển khoản tính từ `validItems` (`10 + 65 = 75` món, đã lọc bỏ `CANCELLED`/`REFUNDED`), nhưng tiêu đề bảng (`Chi Tiết Từng Món Hàng & Dòng Tiền ({filteredItems.length})`) lại lấy trực tiếp từ `filteredItems` chưa lọc 3 món hủy/hoàn ➔ hiện `78`.
  - **Tại `/admin/escrow`** ([`adminEscrowFinance.ts`](file:///e:/HuKi/web/src/ui/utils/adminEscrowFinance.ts#L47-L96)):
    - `totalCount` lấy `items.length` (`106`), nhưng trong `items.forEach`, các món `CANCELLED` (dòng 80–84) và `isUnpaidOnlineOrder` (dòng 91–92) bị `return;` bỏ qua không cộng vào tab nào ➔ tổng 5 tab con chỉ còn `20 + 3 + 4 + 3 + 62 = 92` (hụt `14` món).
- **Ma trận Domino:** Thuần túy logic đếm/nhóm ở Frontend (`sellerFinanceEngine.ts`, `escrow/page.tsx`, `reports/page.tsx`, `adminEscrowFinance.ts`, `AdminEscrowView.tsx`). Cần cẩn thận cập nhật các unit test liên quan (`adminEscrowFinance.test.ts` nếu thay đổi `AdminEscrowFinanceStats`), không đụng DB hay luồng tiền.

---

### 3. `BUG-FIN-03`: Lỗi hiển thị Admin (`/admin/escrow` & `/admin/finance`)
- **Tầng 1–3 (DB / BE / Gateway):**
  - API danh sách `PayoutRequest` cho Admin trả về `storeId` (UUID) nhưng chưa đính kèm/map `storeName` (hoặc `bankSnapshot.accountHolder` đang chứa tên chủ TK/gian hàng nhưng cột `Gian hàng` chỉ bind `key: 'storeId'`).
- **Tầng 4 (Frontend Client):**
  - **Trạng thái gộp đơn đa shop trên `/admin/escrow`** ([`AdminEscrowView.tsx`](file:///e:/HuKi/web/src/ui/components/admin/AdminEscrowView.tsx#L995-L1034)):
    - Dùng `const anyRefunded = row.items.some((i) => i.escrowStatus === 'REFUNDED')` và ưu tiên nhánh `anyRefunded` trước `anyPending` và trước trạng thái `HOLDING`. Hệ quả: đơn đa shop `#ORD-MXCYBSYK-E4EA9564` có 1 món `REFUNDED`, 1 món `CANCELLED` và 1 món `HOLDING` (`Chờ sàn giải ngân +40.612đ`) vẫn bị gắn nhãn chung **`Đã hoàn tiền`**.
  - **Thời hạn đổi trả `5 phút` vs `3 phút`:**
    - Trong source code hiện tại, [`escrowConfig.ts`](file:///e:/HuKi/web/src/ui/constants/escrowConfig.ts#L13) đã đặt `DURATION_LABEL: '3 phút'` và [`AdminEscrowView.tsx`](file:///e:/HuKi/web/src/ui/components/admin/AdminEscrowView.tsx#L1551) có dùng `{ESCROW_CONFIG.DURATION_LABEL}`. Ảnh chụp UAT hiển thị `5 phút` là do bản build/container trên UAT đang chạy config cũ trước khi đồng bộ `3 phút` (cần kiểm chứng lại khi deploy Bước 7).
  - **Cột `Gian hàng` hiện UUID thô trên `/admin/finance`** ([`AdminFinanceView.tsx`](file:///e:/HuKi/web/src/ui/components/admin/AdminFinanceView.tsx#L560-L565)):
    - Cột `{ key: 'storeId', title: 'Gian hàng' }` không có hàm `render` để map `storeName`, nên hiển thị nguyên UUID (`594d946a-...`, `88888888-...`).
- **Ma trận Domino:** Thuần túy tầng hiển thị Admin (và có thể bổ sung `storeName` vào DTO trả về từ `payout.service.ts` nếu cần), **0 rủi ro** lên tính toán ví, giải ngân hay đổi trả.

---

## 📌 BƯỚC 2 — GIAI ĐOẠN 2: PHÂN TÍCH NGUYÊN NHÂN GỐC RỄ 4 TẦNG & MA TRẬN DOMINO (`BUG-FIN-04`, `BUG-FIN-05`, `BUG-FIN-06`)

> **Trạng thái:** Đã khảo sát code thực tế (KHÔNG sửa code).

### 4. `BUG-FIN-04`: Lệch công thức `affiliateCommission` (`+35.437đ` vs `+37.406đ`) và `getStoreWallet` ghi đè tăng ảo `availableBalance` (`6.035.549đ`)
- **Tầng 1 (Database):**
  - Bảng `AffiliateCommission` lưu hoa hồng CTV theo đơn/món (`status`: `PENDING`, `HOLDING`, `AVAILABLE`, `PAID`...).
  - Bảng `Wallet` lưu `availableBalance` hiện tại; `WalletTransaction` lưu từng bút toán phát sinh.
- **Tầng 2 (Backend Services):**
  - [`settlement.service.ts`](file:///e:/HuKi/platform/apps/commerce-service/src/modules/orders/settlement.service.ts#L155-L158) (dòng 535–545 & 155–158): khi giải ngân thật, tính $\text{sellerNet} = \text{merchandiseNet} - \text{platformCommission} - \text{affiliateCommission} + \text{platformSubsidy}$ (`39.375 - 1.969 - 1.969 = 35.437đ`) và ghi vào `WalletTransaction`.
  - [`orders.service.ts` (`sellerListEscrowItems`)](file:///e:/HuKi/platform/apps/commerce-service/src/modules/orders/orders.service.ts#L3604-L3608): chỉ query `affiliateCommission` với `status: { in: ['PENDING', 'HOLDING', 'AVAILABLE'] }`. Nếu hoa hồng đã chuyển sang `PAID`/`SETTLED` (hoặc trạng thái khác), `commissionMap` trả về `0`, làm `sellerNet` trả cho UI thành `37.406đ` (thiếu trừ `1.969đ`).
  - [`wallet.service.ts` (`getStoreWallet`)](file:///e:/HuKi/platform/apps/commerce-service/src/modules/wallet/wallet.service.ts#L275-L276): **không hề query `affiliateCommission`**, chỉ tính `net = merchandiseNet - Math.round(merchandiseNet * 0.05)` (`37.406đ`), rồi tại dòng 444–457 **ghi đè thẳng** `wallet.availableBalance` trong DB! Kết quả là mỗi lần mở trang ví, `getStoreWallet` tự cộng ngược lại toàn bộ tiền hoa hồng Affiliate (và các đơn cũ chưa có bút toán) vào `availableBalance` (`6.035.549đ`).
- **Tầng 3 (Gateway & Proxy):** Forward trực tiếp payload từ `commerce-service`.
- **Tầng 4 (Frontend Client):**
  - [`web/src/app/seller/escrow/page.tsx`](file:///e:/HuKi/web/src/app/seller/escrow/page.tsx#L571-L580): thẻ "Dòng Tiền Quyết Toán" chỉ render `Doanh thu tạm tính` (`it.subtotal`) và `Phí sàn dịch vụ (5%)` (`it.platformFee`), **không render dòng `Hoa hồng Affiliate`** ngay cả khi có phát sinh.
- **Ma trận Domino:**
  - **Rút tiền (`payout.service.ts`):** Đọc `wallet.availableBalance` — nếu đang bị `getStoreWallet` ghi đè cao hơn tiền thực, Seller có thể rút lố phần tiền hoa hồng CTV.
  - **Đổi trả / Trọng tài (`orders.service.ts`):**
    1. Thắng kiện trọng tài (`ORDER_ESCROW_RELEASE`, dòng 5877–5879) đang tính `sellerNet = subtotal - 5%` (chưa trừ `affiliateCommission`).
    2. Trừ phí ship thu hồi (`RETURN_SHIPPING_FEE`, dòng 6912–6938) đọc `wallet.availableBalance` — bị ảnh hưởng trực tiếp nếu `availableBalance` sai.
  - **Affiliate (`affiliate-wallet.service.ts`):** Tuyệt đối không được bỏ trừ `affiliateCommission` ở `settlement.service.ts`.

---

### 5. `BUG-FIN-05`: Sổ cái `/seller/finance` trộn 2 ví (`storeId` + `businessId`) & đứt quãng do ẩn dòng (`BUG-101`)
- **Tầng 1 (Database):** Tồn tại nhiều hơn 1 bản ghi `Wallet` liên quan tới cùng một Shop (1 ví gắn `storeId`, 1 ví cũ gắn `businessId`).
- **Tầng 2 (Backend Services):**
  - [`wallet.service.ts` (`getTransactions`)](file:///e:/HuKi/platform/apps/commerce-service/src/modules/wallet/wallet.service.ts#L501-L528): gom `walletIds` từ toàn bộ `candidateStoreIds` (`storeId` + `businessId`) rồi query `walletTransaction.findMany({ where: { walletId: { in: walletIds } }, orderBy: { createdAt: 'desc' } })`. Khi 2 ví cùng có giao dịch ở `02/12/2026 22:46`, 2 chuỗi `availableBefore → availableAfter` độc lập (`365.550đ → 841.050đ` và `2.089.275đ → 2.465.819đ`) bị trộn đan xen vào 1 bảng.
  - Ngoài ra, logic lọc `BUG-101` (dòng 530–671) ẩn các dòng của đơn đa shop chưa hoàn tất hết kiện hoặc đang có `returnRequest` mở, làm cột `Khả dụng sau` bị nhảy cóc (`3.411.050đ` ➔ `3.551.608đ`).
- **Tầng 4 (Frontend Client):** [`web/src/app/seller/finance/page.tsx`](file:///e:/HuKi/web/src/app/seller/finance/page.tsx#L739-L780) render nguyên mảng `items` từ API.
- **Ma trận Domino:**
  - Nếu bỏ gộp `businessId` mà không migrate/đối soát ví cũ trước, các giao dịch hoặc số dư cũ nằm ở ví `businessId` sẽ bị mất khỏi màn hình Seller.
  - Quy tắc ẩn đơn đang đổi trả (`BUG-101`) cần giữ cẩn thận để không làm rối số liệu khi đơn đang khiếu nại.

---

### 6. `BUG-FIN-06`: Bất nhất dữ liệu quá khứ trong DB (`Wallet`, `WalletTransaction`, `SellerOrder`, `PayoutRequest`)
- **Tầng 1 (Database):**
  - `wallet.availableBalance` (`6.035.549đ`) không khớp tổng `WalletTransaction` (`3.587.045đ`) và cũng không khớp `Đã giải ngân - Đã rút` (`3.420.089đ`), do `getStoreWallet` đã nhiều lần ghi đè `availableBalance` (cộng thiếu trừ Affiliate, cộng gộp từ nhiều ví) mà không sinh bút toán `WalletTransaction`.
- **Ma trận Domino:**
  - Chỉ sửa code mới ở `BUG-FIN-04/05` sẽ không tự làm sạch số dư `6.035.549đ` đang nằm sẵn trong DB. Cần có kịch bản kiểm tra DB thật + bút toán điều chỉnh/đối soát minh bạch (hoặc gộp ví chuẩn) để `Wallet.availableBalance` khớp 100% với Sổ cái và Payout.
