import type { Metadata, Viewport } from "next";
import "./globals.css";
import { RouteBackground } from "@/components/route-background";
import { HolidayDecor } from "@/components/holiday-decor";

export const metadata: Metadata = {
  applicationName: "Do4a",
  title: "Do4a Staff Only",
  description: "Do4a internal staff management system",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    title: "Do4a",
    statusBarStyle: "black-translucent",
  },
  formatDetection: {
    telephone: false,
  },
  icons: {
    icon: [
      { url: "/icons/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-192x192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
    shortcut: ["/icons/favicon-32x32.png"],
  },
  other: {
    "mobile-web-app-capable": "yes",
    "apple-mobile-web-app-capable": "yes",
    "apple-mobile-web-app-title": "Do4a",
    "apple-mobile-web-app-status-bar-style": "black-translucent",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
  themeColor: "#120d0d",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ru">
      <body className="bg-[#050404]">
        <RouteBackground />
        <HolidayDecor />
        <div className="relative z-10">{children}</div>
      </body>
    </html>
  );
}
