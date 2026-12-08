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
