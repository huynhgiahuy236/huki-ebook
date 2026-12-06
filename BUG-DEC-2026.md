# 📋 DANH MỤC BUG ĐỢT THÁNG 12/2026 (BUG-DEC-2026)
> **Tuân thủ quy trình:** [`readme-bug.md`](file:///e:/HuKi/readme-bug.md)  
> **Nhánh làm việc:** `develop` (sẽ tạo nhánh `fix/...` khi vào Bước 4)  
> **Môi trường ảnh hưởng:** Local, UAT (`huki-uat.duckdns.org`), Production (cùng mã nguồn `escrow.service.ts` & `AdminEscrowView.tsx`)

---

## 📌 BƯỚC 1: TIẾP NHẬN & CHUẨN HÓA HỒ SƠ LỖI (5W1H)

### `BUG-105`: Đơn hàng COD / PayOS đã hủy vẫn hiển thị "Đang giữ" & "Chờ giao hàng" trên `/admin/escrow`, thiếu cập nhật realtime
- **Who (Role):** `PLATFORM_ADMIN`, `BUYER`
- **Where (Route/Screen):** `/admin/escrow` (`AdminEscrowView.tsx`) & `platform/apps/commerce-service/src/modules/orders/escrow.service.ts`
- **Environment Scope:** **Cả 3 môi trường (Local, UAT, Production)** — do logic chung trong `escrow.service.ts` và `AdminEscrowView.tsx`.
- **What (Expected vs Actual):**
  - *Expected:* Khi đơn COD hoặc PayOS bị hủy (`CANCELLED`), bảng Escrow Admin phải chuyển trạng thái dòng tiền sang **Đã hủy** (với COD) hoặc **Chờ hoàn tiền / Đã hoàn tiền** (với PayOS đã thanh toán), không hiện **Đang giữ**, **Chờ giao hàng**, **Tự động theo giao hàng**, và tự động cập nhật realtime.
  - *Actual:* Đơn `#ORD-MXBPH32F-9CC2200C` (COD) dù đã hủy nhưng vẫn hiển thị `Đang giữ`, `Chờ giao hàng`, `Tự động theo giao hàng` và không cập nhật realtime.
- **Evidence:** Ảnh chụp màn hình do User cung cấp ngày 06/12/2026.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận (Chờ bổ sung thêm bug hoặc chốt phạm vi sang Bước 2)`

### `BUG-106` (Re-open `BUG-97`): Mua đơn đa shop, 1 shop đã giao xong nhưng shop khác chưa xong vẫn không đánh giá được
- **Who (Role):** `BUYER`
- **Where (Route/Screen):** Trang chi tiết đơn hàng (`/orders/[id]`), trang sách (`/books/[slug]`) & `community-service` (`review-verification.service.ts`)
- **Environment Scope:** **Cả 3 môi trường (Local, UAT, Production)**
- **What (Expected vs Actual):**
  - *Expected:* Trong đơn hàng nhiều shop (`sellerOrders`), shop nào đã giao xong/hoàn thành (`DELIVERED` / `COMPLETED`) thì Buyer phải đánh giá được ngay, không bị phụ thuộc vào tiến độ của shop khác.
  - *Actual:* Đã sửa `review-verification.service.ts` ở Backend nhưng trên thực tế vẫn không đánh giá được (cần kiểm tra lại cả điều kiện hiển thị/chặn ở Frontend lẫn Backend).
- **Evidence:** Phản hồi trực tiếp từ User ngày 06/12/2026.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận`

### `BUG-107`: Bật Bảo Trì Hệ Thống thành công (HTTP 201) nhưng không đẩy người dùng ra trang bảo trì
- **Who (Role):** `PLATFORM_ADMIN`, `BUYER`, `SELLER`
- **Where (Route/Screen):** `/admin/maintenance` (`maintenanceService.ts`) & Middleware/Guard chặn bảo trì (`web/src/middleware.ts` hoặc `MaintenanceGuard`)
- **Environment Scope:** **Cả 3 môi trường (Local, UAT, Production)**
- **What (Expected vs Actual):**
  - *Expected:* Khi Admin bật chế độ bảo trì và bấm lưu, **tất cả các trình duyệt / thiết bị khác** (ngoại trừ `PLATFORM_ADMIN` hoặc người dùng có **Master Bypass Key** hợp lệ) đều phải bị đẩy ra trang bảo trì (`/maintenance`) ngay lập tức (realtime qua Socket + kiểm tra từ Backend).
  - *Actual:* Chỉ có trình duyệt vừa bấm bật mới bị đẩy ra trang bảo trì sau khi đăng xuất, còn các trình duyệt/thiết bị khác vẫn truy cập bình thường.
- **Evidence:** Phản hồi trực tiếp từ User ngày 06/12/2026.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận`

### `BUG-108` (Kiểm tra lại `BUG-99`): Đơn hàng tự động hoàn thành dù đã bị hủy trước đó
- **Who (Role):** `SYSTEM`, `BUYER`, `SELLER`
- **Where (Route/Screen):** `orders.service.ts`, `order-completion.service.ts` và các cron/worker tự động hoàn thành đơn
- **Environment Scope:** **Cả 3 môi trường (Local, UAT, Production)**
- **What (Expected vs Actual):**
  - *Expected:* Đơn hàng hoặc kiện hàng (`sellerOrder`) đã `CANCELLED` tuyệt đối không bao giờ được tự động chuyển sang `COMPLETED`.
  - *Actual:* Cần kiểm tra lại toàn bộ các điểm có thể tự động hoàn thành đơn (ngoài luồng nộp COD fallback đã sửa ở `BUG-99`).
- **Evidence:** Yêu cầu kiểm tra lại từ User ngày 06/12/2026.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận`

### `BUG-109`: Chuẩn hóa `/admin/seller-features` sang Grouped Data Table (như mẫu Ảnh 3) & đồng bộ nhãn trạng thái `/admin/returns` (Ảnh 4)
- **Who (Role):** `PLATFORM_ADMIN`
- **Where (Route/Screen):** `/admin/seller-features` (Ảnh 2) & `/admin/returns` (Ảnh 4)
- **Environment Scope:** **Cả 3 môi trường (Local, UAT, Production)**
- **What (Expected vs Actual):**
  - *Expected:*
    1. `/admin/seller-features` hiển thị dạng Grouped Data Table chuẩn (header xanh đậm, checkbox, nút tắt/bật, phân trang giống Ảnh 3) thay vì card grid hiện tại.
    2. Nhãn trạng thái ở `/admin/returns` (Ảnh 4: `Shop đồng ý`, `Đã gửi Shop`, `Đã đổi hàng`, `Khách thắng`) đồng bộ style pill nhỏ có chấm tròn giống Ảnh 3.
  - *Actual:* `/admin/seller-features` vẫn đang ở dạng card grid; nhãn ở `/admin/returns` chưa đồng bộ với các bảng khác.
- **Evidence:** 4 ảnh chụp màn hình do User cung cấp ngày 06/12/2026.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận`

### `BUG-110` (Re-open `BUG-102`): Sidebar Seller, Admin, Shipper — Active đúng mục đang bấm & Badge số lượng realtime
- **Who (Role):** `SELLER`, `PLATFORM_ADMIN`, `DELIVERY_STAFF` (Shipper)
- **Where (Route/Screen):** `SellerSidebar`, `AdminSidebar`, `ShipperSidebar`
- **Environment Scope:** **Cả 3 môi trường (Local, UAT, Production)**
- **What (Expected vs Actual):**
  - *Expected:* Bấm mục nào thì active đúng mục đó (kể cả Admin, Seller, Shipper); các mục do User chọn phải hiển thị số lượng (badge) chuẩn từ DB và cập nhật realtime.
  - *Actual:* Trạng thái active và số hiển thị trên Sidebar chưa hoạt động đồng bộ.
- **Evidence:** Phản hồi trực tiếp từ User ngày 06/12/2026.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận (Chờ User chọn danh sách mục hiển thị số)`

### `BUG-111` (Nâng cấp `BUG-104`): Quên mã PIN ví Seller — Thay `window.prompt` bằng Modal UI chuẩn & gửi OTP qua Email thật
- **Who (Role):** `SELLER`
- **Where (Route/Screen):** `/seller/finance` (`web/src/app/seller/finance/page.tsx`) & `wallet-security.service.ts`
- **Environment Scope:** **Cả 3 môi trường (Local, UAT, Production)**
- **What (Expected vs Actual):**
  - *Expected:* Bấm `Quên PIN?` mở Modal UI gọn gàng, tinh tế (Bước 1: gửi OTP về Email thật của tài khoản Seller; Bước 2: nhập OTP 6 số + nhập PIN mới 6 số + xác nhận PIN mới; hiển thị rõ lỗi từ API nếu fail). Gửi email thật hoạt động trên Local, UAT, Production.
  - *Actual:* Đang dùng `window.prompt` thô sơ, che mất lỗi thật từ API (`Không lấy được mã phiên OTP`), và cần đảm bảo email gửi tới đúng địa chỉ email thật của Seller.
- **Evidence:** Phản hồi trực tiếp từ User ngày 06/12/2026.
- **Trạng thái:** `Bước 1 — Đã tiếp nhận`

---

## 📌 CÁC MỤC CHỜ QUYẾT ĐỊNH HƯỚNG XỬ LÝ (SỬA / VIỆT HÓA / BỎ)

### `TASK-01`: Hệ thống Sao Quả Tạ & Trọng tài Phạt / Kháng nghị *(Có Backend + DB thật)*
- **Backend:** `commerce-service/src/modules/sanctions/` (`sanctions.controller.ts`, `sanctions.service.ts`, `appeals.service.ts`) & `business-service/src/modules/penalty/` (`penalty.controller.ts`, `penalty.service.ts`)
- **Frontend:** `sanctionsApi.ts`, `sellerPenaltyService.ts`, `app/api/seller/penalties/route.ts`, `AdminPenaltyArbitrationView.tsx`, `AdminAppealsView.tsx`, `AdminFlashSaleView.tsx`, `SellerAppealsView.tsx`, `SellerFlashSaleView.tsx`
- **Trạng thái:** `Chờ User quyết định sửa hoặc giữ/bỏ`

### `TASK-02`: Trang `/admin/settings` — Cài Đặt Hệ Thống *(KHÔNG có Backend — đang là Mock State cứng)*
- **Backend:** Không có API
- **Frontend:** `web/src/app/admin/settings/page.tsx`, `AdminSettingsView.tsx` (`useState` & mảng `auditLogs` cứng), `AdminLayout.tsx` (menu `Cài Đặt Hệ Thống`)
- **Trạng thái:** `Chờ User quyết định xây Backend thật hay gỡ bỏ`

### `TASK-03`: Chi tiết Đối soát Tài chính — 82 sai lệch *(Có Backend + DB thật)*
- **Backend:** `commerce-service/src/modules/reconciliation/` (`finance-reconciliation.controller.ts`, `finance-reconciliation.service.ts`, `reconciliation.dto.ts`)
- **Frontend:** `AdminFinanceView.tsx`, `walletApi.ts`
- **Trạng thái:** `Chờ User quyết định Việt hóa UI & đồng bộ dữ liệu hay ẩn/bỏ`
