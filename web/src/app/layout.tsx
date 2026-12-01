import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Be_Vietnam_Pro, Newsreader } from "next/font/google";
import "./globals.css";
import { Providers } from "./providers";

const beVietnamPro = Be_Vietnam_Pro({
  subsets: ["vietnamese", "latin"],
  weight: ["300", "400", "500", "600", "700"],
  display: "swap",
  variable: "--font-sans",
});

const newsreader = Newsreader({
  subsets: ["vietnamese", "latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
  variable: "--font-editorial",
});

const siteUrl =
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.NODE_ENV === "production" ? "https://hukiebook.duckdns.org" : "http://localhost:3100");

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  alternates: {
    canonical: "./",
  },
  title: {
    default: "HUKI EBOOK - Sàn Mua Bán Sách & Đọc Ebook Bản Quyền",
    template: "%s | HUKI EBOOK",
  },
  description: "Nền tảng khám phá, mua bán sách giấy đa nhà bán và đọc sách điện tử bản quyền trực tuyến hàng đầu HUKI EBOOK.",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html
      lang="vi"
      className={`h-full antialiased ${beVietnamPro.variable} ${newsreader.variable}`}
      suppressHydrationWarning
    >
      <head>
        <meta name="referrer" content="no-referrer" />
        <link rel="apple-touch-icon" href="/ai_huki.png" />
        <link rel="preconnect" href="https://res.cloudinary.com" crossOrigin="anonymous" />
        <link
          rel="preload"
          as="font"
          type="font/woff2"
          href="/fonts/material-symbols-outlined.woff2"
          crossOrigin="anonymous"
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
