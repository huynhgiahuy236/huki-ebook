import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import "./ui.css";
import { Providers } from "./providers";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3100"),
  title: {
    default: "HUKI EBOOK - Sàn Mua Bán Sách Giấy & Đọc Ebook Bản Quyền",
    template: "%s | HUKI EBOOK",
  },
  description: "Nền tảng khám phá, mua bán sách giấy đa nhà bán và đọc sách điện tử bản quyền trực tuyến hàng đầu HUKI EBOOK.",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="vi" className="h-full antialiased" suppressHydrationWarning>
      <head>
        <meta name="referrer" content="no-referrer" />
        <link rel="apple-touch-icon" href="/ai_huki.png" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:ital,wght@0,300;0,400;0,500;0,600;0,700;1,400&family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;0,6..72,700;1,6..72,400;1,6..72,600&display=swap"
          rel="stylesheet"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&display=swap"
          rel="stylesheet"
        />
      </head>
      <body
        className="h-full bg-[#f2fbf9] text-[#141d1c] font-sans antialiased selection:bg-[#003b2b] selection:text-white"
        suppressHydrationWarning
      >
        <Providers>
          {children}
        </Providers>
      </body>
    </html>
  );
}
