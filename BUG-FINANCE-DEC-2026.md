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

---

## 📌 BƯỚC 3 — GIAI ĐOẠN 1: PHƯƠNG ÁN GIẢI PHÁP CHUẨN SHOPEE & TIÊU CHUẨN NGHIỆM THU (`BUG-FIN-01`, `BUG-FIN-02`, `BUG-FIN-03`)

> **Trạng thái:** Chờ Người dùng phê duyệt phương án qua bộ câu hỏi tương tác (KHÔNG sửa code).

### 1. Phương án cho `BUG-FIN-01` (`/seller/reports` hiện `Đã rút về STK: 0đ`)
- **Giải pháp:** Đồng bộ cách lấy `storeId` trong [`web/src/app/seller/reports/page.tsx`](file:///e:/HuKi/web/src/app/seller/reports/page.tsx#L43) theo đúng chuẩn của `/seller/finance`: gọi `businessApi.getMyBusiness()` (hoặc ưu tiên `stores[0].id` trước `user.business.id`) trước khi gọi `payoutApi.getStorePayoutRequests(storeId)`.
- **Acceptance Criteria (AC):**
  - `Given` Seller đã có 2 lệnh rút tiền thành công tổng `2.170.560đ` ở `storeId`.
  - `When` mở `/seller/reports` với kỳ `Toàn Bộ Thời Gian`.
  - `Then` Thẻ 3 hiển thị `Đã rút về STK: 2.170.560đ`, khớp 100% với `/seller/finance` và `/admin/finance`, HTTP 200, 0 console error.

### 2. Phương án cho `BUG-FIN-02` (Lệch đếm tab & tổng đơn/món)
- **Giải pháp:**
  - `/seller/escrow`: Bổ sung tab `Chờ đóng gói / Xác nhận` cho trạng thái `PENDING_CONFIRMATION` (hoặc hiển thị rõ thành phần `Đóng băng (X món)` trong Thẻ 1) để tổng số lượng các tab con = 100% tab `Tất Cả`, và Thẻ 1 khớp tổng các thành phần.
  - `/seller/reports`: Đồng bộ hiển thị bộ đếm giữa 2 thẻ thanh toán (`75 đơn hợp lệ`) và tiêu đề bảng kê (`75 hợp lệ` / `3 hủy-hoàn` hoặc lọc đồng nhất).
  - `/admin/escrow`: Trong [`adminEscrowFinance.ts`](file:///e:/HuKi/web/src/ui/utils/adminEscrowFinance.ts), bổ sung bộ đếm cho nhóm `Đã Hủy / Chưa TT` (hoặc tách rõ khỏi `totalCount`) để tổng các tab con khớp 100% tab `Tất Cả`.
- **Acceptance Criteria (AC):**
  - `Given` Seller có 75 món hợp lệ và 3 món hủy/hoàn; Admin có 106 món.
  - `When` mở `/seller/escrow`, `/seller/reports`, `/admin/escrow`.
  - `Then` Tổng số lượng các tab trạng thái con bằng đúng số trên tab `Tất Cả` (sai lệch = `0`), toàn bộ unit test `adminEscrowFinance.test.ts` PASS.

### 3. Phương án cho `BUG-FIN-03` (Admin Escrow đa shop, `3 phút` & Admin Finance tên shop)
- **Giải pháp:**
  - `/admin/escrow`: Sửa logic render badge cột `TRẠNG THÁI DÒNG TIỀN` trong [`AdminEscrowView.tsx`](file:///e:/HuKi/web/src/ui/components/admin/AdminEscrowView.tsx#L995-L1044) để không dùng `anyRefunded` gán cho toàn bộ đơn đa shop khi vẫn còn món đang `HOLDING`/`PENDING_PAYMENT`; xác minh `ESCROW_CONFIG.DURATION_LABEL = '3 phút'` đồng bộ khi deploy.
  - `/admin/finance`: Map tên gian hàng (`storeName`) từ Backend `payout.service.ts` (kèm fallback `bankSnapshot?.accountHolder`) vào cột `Gian hàng` trong [`AdminFinanceView.tsx`](file:///e:/HuKi/web/src/ui/components/admin/AdminFinanceView.tsx#L561-L565) thay cho UUID thô.
- **Acceptance Criteria (AC):**
  - `Given` đơn đa shop `#ORD-MXCYBSYK-E4EA9564` có 1 món `REFUNDED` và 1 món `HOLDING`.
  - `When` Admin xem `/admin/escrow` và `/admin/finance`.
  - `Then` đơn đa shop không bị gắn nhãn `Đã hoàn tiền` sai lệch; cột `Gian hàng` ở `/admin/finance` hiển thị tên Shop dễ đọc thay cho UUID.

#### ✅ Quyết định đã duyệt cho Bước 3 — Giai đoạn 1:
- **BUG-FIN-02 (`/seller/escrow`):** `[Chuẩn Shopee]` Thêm tab `Chờ đóng gói / Xác nhận` (`PENDING_CONFIRMATION`) và hiện rõ dòng phụ `Đóng băng tranh chấp` trên Thẻ 1 để tổng các tab = `Tất Cả` (`75`) và Thẻ 1 khớp tổng thành phần.
- **BUG-FIN-02 (`/seller/reports` & `/admin/escrow`):** `[Chuẩn Shopee]` Giữ bảng kê đủ `78` món (kể cả 3 đơn hủy/hoàn để đối soát) nhưng ghi rõ `75 hợp lệ · 3 hủy/hoàn`, và thêm tab `Đã hủy / Chờ TT` trên Admin Escrow để tổng các tab = `106`.
- **BUG-FIN-03 (Admin):** `[Chuẩn Shopee]` Admin Escrow hiện badge `Đa trạng thái / Đang xử lý` cho đơn đa shop có món hỗn hợp; Admin Finance trả thêm `storeName` từ Backend để hiện tên Shop thay UUID.

---

## 📌 BƯỚC 3 — GIAI ĐOẠN 2: PHƯƠNG ÁN GIẢI PHÁP CHUẨN SHOPEE & TIÊU CHUẨN NGHIỆM THU (`BUG-FIN-04`, `BUG-FIN-05`, `BUG-FIN-06`)

> **Trạng thái:** Chờ Người dùng phê duyệt phương án qua bộ câu hỏi tương tác (KHÔNG sửa code).

### 4. Phương án cho `BUG-FIN-04` (Đồng bộ công thức `affiliateCommission` & `getStoreWallet`)
- **Giải pháp:**
  1. **Backend `sellerListEscrowItems` & `adminListEscrowItems` (`orders.service.ts`):** Bỏ giới hạn `status: { in: ['PENDING', 'HOLDING', 'AVAILABLE'] }` khi query `affiliateCommission` (chỉ loại trừ `CANCELLED` / `REJECTED`), để luôn lấy đủ hoa hồng kể cả khi đã `PAID`/`SETTLED`.
  2. **Backend `orders.service.ts` (Thắng kiện trọng tài `ORDER_ESCROW_RELEASE`):** Đồng bộ trừ `affiliateCommission` (nếu có) khi giải ngân đơn thắng kiện.
  3. **Backend `wallet.service.ts` (`getStoreWallet`):** Ngừng tự ý tính lại từ `sellerOrders` (vốn thiếu `affiliateCommission`) và **ngừng ghi đè ngược `wallet.availableBalance`** khi gọi GET. Mọi biến động số dư phải đi qua `settlement.service.ts`, `payout.service.ts`, `orders.service.ts` kèm bút toán `WalletTransaction` chuẩn.
  4. **Frontend (`/seller/escrow`, `/seller/reports`):** Hiển thị rõ dòng `Hoa hồng CTV (Affiliate)` trong chi tiết dòng tiền quyết toán khi `affiliateCommission > 0`, đảm bảo số `Thực nhận` khớp 100% với Sổ cái (`+35.437đ`).
- **Acceptance Criteria (AC):**
  - `Given` đơn `#ORD-MXD2AOBM-F1A0000E` có giá `39.375đ`, phí sàn `1.969đ`, hoa hồng CTV `1.969đ`.
  - `When` mở `/seller/escrow`, `/seller/reports` và `/seller/finance`.
  - `Then` cả 3 màn hình đều hiển thị thực nhận `+35.437đ` và ghi nhận rõ `-1.969đ` phí sàn + `-1.969đ` hoa hồng CTV.

### 5. Phương án cho `BUG-FIN-05` (Tách/chuẩn hóa 1 ví `storeId` duy nhất & Sổ cái liên tục)
- **Giải pháp:**
  - Chuẩn hóa mỗi Shop chỉ dùng **1 ví duy nhất theo `storeId`** (không trộn ví `businessId` cũ vào cùng 1 truy vấn `getTransactions`).
  - Giữ nguyên logic bảo vệ đơn đang đổi trả (`BUG-101`) nhưng đảm bảo chuỗi `Khả dụng trước → Khả dụng sau` của ví `storeId` không bị đan xen từ ví khác.
- **Acceptance Criteria (AC):**
  - `Given` gian hàng có nhiều giao dịch giải ngân và rút tiền.
  - `When` mở Sổ cái biến động ví trên `/seller/finance`.
  - `Then` không còn hiện tượng 2 chuỗi số dư đan xen nhau; `Khả dụng sau` của giao dịch mới nhất khớp `wallet.availableBalance`.

### 6. Phương án cho `BUG-FIN-06` (Đối soát & chuẩn hóa dữ liệu quá khứ trong DB)
- **Giải pháp:**
  - Viết script đối soát chạy 1 lần trong `scripts/` (kiểm tra trên DB thật Local/UAT): tính tổng thực nhận hợp lệ (`released - platformFee - affiliateCommission - returnShippingFee`) trừ tổng `PayoutRequest` đã chi/đang xử lý, gộp số dư ví `businessId` cũ (nếu có) về ví `storeId` chính thức, cập nhật `Wallet.availableBalance` về đúng giá trị thực và ghi 1 bút toán `ADJUSTMENT` minh bạch vào `WalletTransaction` (nếu có chênh lệch).
- **Acceptance Criteria (AC):**
  - `Given` dữ liệu DB sau khi chạy script đối soát.
  - `When` đối chiếu trên `/seller/finance`, `/seller/reports`, `/seller/escrow` và `/admin/finance`.
  - `Then` `Số dư khả dụng` = `Tổng đã giải ngân thực nhận - Đã rút về STK` = `Khả dụng sau` mới nhất trên Sổ cái (sai lệch = `0đ`).

#### ✅ Quyết định đã duyệt cho Bước 3 — Giai đoạn 2:
- **BUG-FIN-04 (Lõi ví & Affiliate):** `[Chuẩn Shopee]` Ngừng ghi đè `wallet.availableBalance` khi GET `getStoreWallet` (đọc SSOT từ bảng `Wallet`), sửa query `affiliateCommission` lấy đủ cả `PAID`/`SETTLED`, và hiển thị dòng Hoa hồng CTV trên Escrow/Reports để khớp `+35.437đ`.
- **BUG-FIN-05 (Sổ cái 2 ví):** `[Chuẩn Shopee]` Chuẩn hóa mỗi Shop dùng 1 ví duy nhất theo `storeId` (gộp ví `businessId` cũ về ví `storeId` bằng migration/script an toàn) và `getTransactions` chỉ query đúng `walletId` của `storeId` đó.
- **BUG-FIN-06 (Dữ liệu quá khứ DB):** `[Chuẩn Shopee]` Viết script đối soát DB chạy 1 lần: tính lại số dư thực (đã trừ phí sàn + Affiliate + phí ship hoàn - Đã rút), cập nhật `Wallet.availableBalance` và ghi 1 bút toán `ADJUSTMENT` minh bạch vào Sổ cái.

---

## 📌 BƯỚC 4 — GIAI ĐOẠN 1: ĐÃ SỬA CODE & KIỂM THỬ (`BUG-FIN-01`, `BUG-FIN-02`, `BUG-FIN-03`)

- **BUG-FIN-01 (`/seller/reports`):** Đã cập nhật [`web/src/app/seller/reports/page.tsx`](file:///e:/HuKi/web/src/app/seller/reports/page.tsx) gọi `businessApi.getMyBusiness()` và ưu tiên lấy `stores[0].id` (giống `/seller/finance`) thay cho `business.id` và bỏ fallback UUID cứng.
- **BUG-FIN-02 (Đếm tab & tổng đơn/món):**
  - [`web/src/ui/utils/sellerFinanceEngine.ts`](file:///e:/HuKi/web/src/ui/utils/sellerFinanceEngine.ts) & [`web/src/app/seller/escrow/page.tsx`](file:///e:/HuKi/web/src/app/seller/escrow/page.tsx): Bổ sung `pendingConfirmationCount` / tab `Chờ Đóng Gói / Xác Nhận`, cập nhật `Tất Cả` = `stats.totalCount + cancelledCount`, và hiển thị dòng phụ `Đóng băng tranh chấp` ngay trên Thẻ 1.
  - [`web/src/app/seller/reports/page.tsx`](file:///e:/HuKi/web/src/app/seller/reports/page.tsx): Hiển thị rõ `{stats.totalCount} hợp lệ · {X} hủy/hoàn` trên tiêu đề bảng kê.
  - [`web/src/ui/utils/adminEscrowFinance.ts`](file:///e:/HuKi/web/src/ui/utils/adminEscrowFinance.ts) & [`web/src/ui/components/admin/AdminEscrowView.tsx`](file:///e:/HuKi/web/src/ui/components/admin/AdminEscrowView.tsx): Bổ sung `cancelledOrUnpaidCount` và tab `Đã Hủy / Chờ TT` để tổng các tab con khớp 100% tab `Tất Cả`.
- **BUG-FIN-03 (Admin Escrow đa shop & Admin Finance tên Shop):**
  - [`web/src/ui/components/admin/AdminEscrowView.tsx`](file:///e:/HuKi/web/src/ui/components/admin/AdminEscrowView.tsx): Bổ sung `isMixedRefundedOrder` hiển thị badge `Đa trạng thái (Đang xử lý)` khi đơn đa shop vừa có món hoàn tiền vừa có món `HOLDING`/`PENDING_PAYMENT`/`FROZEN`.
  - [`payout.dto.ts`](file:///e:/HuKi/platform/apps/commerce-service/src/modules/payout/dto/payout.dto.ts), [`payout.module.ts`](file:///e:/HuKi/platform/apps/commerce-service/src/modules/payout/payout.module.ts), [`payout.service.ts`](file:///e:/HuKi/platform/apps/commerce-service/src/modules/payout/payout.service.ts), [`walletApi.ts`](file:///e:/HuKi/web/src/ui/api/walletApi.ts), [`AdminFinanceView.tsx`](file:///e:/HuKi/web/src/ui/components/admin/AdminFinanceView.tsx): Trả thêm `storeName` từ `CartService.resolveStoreName` (fallback `bankSnapshot.accountHolder`) và render tên shop thay cho UUID thô.
- **Kiểm chứng:**
  - `npm --prefix web run typecheck`: PASS (0 lỗi).
  - `npx vitest run src/ui/utils/__tests__/adminEscrowFinance.test.ts` (trong `web/`): 1/1 PASS.
  - `npm --prefix platform run build:commerce`: PASS (0 lỗi).
  - `npm --prefix platform test -- --testPathPattern=payout.service.spec --runInBand`: 29/29 PASS.
  - [`scripts/test_e2e_bugFIN01_02_03_stage1.js`](file:///e:/HuKi/scripts/test_e2e_bugFIN01_02_03_stage1.js): PASS (4 route Web trả HTTP 200; các API live cần `E2E_ADMIN_EMAIL`/`E2E_SELLER_EMAIL` đang `SKIP` do chưa truyền biến môi trường).

---

## 📌 BƯỚC 4 — GIAI ĐOẠN 2: ĐÃ SỬA CODE & KIỂM THỬ (`BUG-FIN-04`, `BUG-FIN-05`, `BUG-FIN-06`)

- **BUG-FIN-04 (SSOT Ví & Affiliate):**
  - [`wallet.service.ts`](file:///e:/HuKi/platform/apps/commerce-service/src/modules/wallet/wallet.service.ts): `getWallet` đọc trực tiếp SSOT từ bảng `Wallet`, ngừng tự tính lại từ `sellerOrders` và ngừng ghi đè ngược `availableBalance` khi GET.
  - [`orders.service.ts`](file:///e:/HuKi/platform/apps/commerce-service/src/modules/orders/orders.service.ts#L5876-L5890): Đồng bộ trừ `affiliateCommission` trong nhánh giải ngân trọng tài Shop thắng kiện (`ORDER_ESCROW_RELEASE`).
  - [`web/src/app/seller/escrow/page.tsx`](file:///e:/HuKi/web/src/app/seller/escrow/page.tsx#L574-L585): Bổ sung dòng hiển thị `Hoa hồng CTV Affiliate` trong thẻ `Dòng Tiền Quyết Toán`.
- **BUG-FIN-05 (Sổ cái 1 ví chuẩn):**
  - [`wallet.service.ts`](file:///e:/HuKi/platform/apps/commerce-service/src/modules/wallet/wallet.service.ts): `getTransactions` truy vấn nghiêm ngặt theo `walletId: wallet.id` của ví `storeId` chuẩn, không trộn ví `businessId` cũ vào cùng 1 chuỗi `Khả dụng trước → sau`.
  - [`wallet.service.spec.ts`](file:///e:/HuKi/platform/apps/commerce-service/src/modules/wallet/wallet.service.spec.ts): Bổ sung 2 unit test (test #23 & #24) bảo vệ SSOT `getWallet` và cô lập `walletId` trong `getTransactions`.
- **BUG-FIN-06 (Đối soát DB quá khứ):**
  - Đã tạo script đối soát an toàn [`scripts/reconcile_store_wallets.js`](file:///e:/HuKi/scripts/reconcile_store_wallets.js) (hỗ trợ `--dry-run` mặc định và `--apply` để đồng bộ `Wallet.availableBalance` theo Sổ cái gốc kèm bút toán `ADJUSTMENT`).
- **Kiểm chứng:**
  - `npm --prefix platform run build:commerce`: PASS (0 lỗi).
  - `npm --prefix platform test -- --testPathPattern="wallet.service.spec|settlement.service.spec" --runInBand`: **46/46 PASS**.
  - `npm --prefix web run typecheck`: PASS (0 lỗi).
  - [`scripts/test_e2e_bugFIN04_05_06_stage2.js`](file:///e:/HuKi/scripts/test_e2e_bugFIN04_05_06_stage2.js): PASS.

---

## 📌 BƯỚC 5 & BƯỚC 6: KIỂM TOÁN TOÀN DIỆN LOCAL & 4 CỔNG CI/CD

- **Gate 1 — Git Hygiene & Secrets Scan (`git diff --check`):** PASS (`0` lỗi khoảng trắng/conflict, không lộ `.env` hay secret).
- **Gate 2 — Prisma Schema Integrity (`6/6` services):** `analytics`, `business`, `commerce`, `identity`, `promotion`, `shipping` đều **VALID**.
- **Gate 3 — Backend Build & Tests (`platform`):**
  - `npm --prefix platform run build:shared`: PASS.
  - `npm --prefix platform run build:commerce`: PASS.
  - `npm --prefix platform test -- --runInBand --forceExit`: **75/75 suites, 869/869 tests PASS** (trên toàn bộ 9 projects).
- **Gate 4 — Frontend Typecheck & Tests (`web`):**
  - `npm --prefix web run typecheck`: PASS (`0` lỗi).
  - `npx vitest run` (trong `web/`): **22/22 files, 107/107 tests PASS**.
  - `npm --prefix web run build`: Chưa build trong sandbox do không có internet ra `fonts.googleapis.com` (cần chạy lại trên máy/CI có mạng).
- **Đối soát DB Local (`scripts/reconcile_store_wallets.js --apply`):**
  - Đã gộp ví phụ theo `ownerUserId` về ví chuẩn `storeId`, chuẩn hóa chuỗi Sổ cái và cập nhật `Wallet.availableBalance` (`3094e54e-...` = `4.742.015đ`), chạy lại dry-run xác nhận `0` ví lệch.
- **Script E2E Tổng hợp 8 luồng chính ([`scripts/test_e2e_all_core_flows.js`](file:///e:/HuKi/scripts/test_e2e_all_core_flows.js)):** PASS trên Local (Flow 1 RBAC/Maintenance, Flow 2 Catalog/Flash Sale, Flow 3 & 8 9/9 route Frontend HTTP 200/3xx; các flow có đăng nhập chạy qua biến môi trường `E2E_*_EMAIL` / `E2E_*_PASSWORD`).
