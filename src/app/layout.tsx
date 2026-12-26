import type { Metadata, Viewport } from "next";
import { Archivo_Black, Inter } from "next/font/google";
import { prefetchDNS } from "react-dom";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { GameProvider } from "@/contexts/GameContext";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Analytics } from "@/components/Analytics";
import { PwaBoot } from "@/components/PwaBoot";
import { SITE_URL } from "@/lib/tokens";
import "./globals.css";

const archivoBlack = Archivo_Black({
  weight: "400",
  variable: "--font-archivo",
  subsets: ["latin"],
  display: "swap",
  preload: true,
});

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
  preload: true,
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: "Cards Against AI",
  description:
    "The unhinged party card game for the chronically online. Play with AI bots in this Cards Against Humanity-inspired game.",
  keywords: [
    "cards against humanity",
    "cards against ai",
    "party game",
    "card game",
    "browser party game",
    "fill in the blank game",
    "multiplayer card game",
    "async party game",
    "AI",
    "multiplayer",
  ],
  authors: [{ name: "Cards Against AI" }],
  alternates: { canonical: "/" },
  robots: { index: true, follow: true },
  openGraph: {
    title: "Cards Against AI",
    description: "The unhinged party card game for the chronically online",
    type: "website",
    siteName: "Cards Against AI",
  },
  twitter: {
    card: "summary_large_image",
    title: "Cards Against AI",
    description: "The unhinged party card game for the chronically online",
  },
  icons: {
    shortcut: "/favicon.ico",
    icon: [
      { url: "/favicon.ico", sizes: "32x32", type: "image/x-icon" },
      { url: "/icon.png", sizes: "32x32", type: "image/png" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
      { url: "/apple-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    title: "Cards Against AI",
    statusBarStyle: "black-translucent",
  },
};

// Structured data: free to play in the browser, no account required.
const jsonLd = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: "Cards Against AI",
  url: SITE_URL,
  description:
    "The unhinged party card game for the chronically online. Play with AI bots in this Cards Against Humanity-inspired game.",
  applicationCategory: "GameApplication",
  operatingSystem: "Any modern web browser",
  browserRequirements: "Requires JavaScript",
  inLanguage: "en",
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  genre: ["Party game", "Card game"],
  author: {
    "@type": "Organization",
    name: "Manaiakalani",
    url: "https://github.com/Manaiakalani",
  },
  license: "https://opensource.org/licenses/MIT",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F4F4EE" },
    { media: "(prefers-color-scheme: dark)", color: "#1A1A1A" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  prefetchDNS("https://analytics.manaiakalani.info");
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (supabaseUrl) {
    try {
      prefetchDNS(new URL(supabaseUrl).origin);
    } catch {
      /* ignore invalid env */
    }
  }
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${archivoBlack.variable} ${inter.variable} antialiased`}
    >
      <head>
        {/* Prevent dark-mode FOUC: apply saved theme before first paint */}
        <script dangerouslySetInnerHTML={{ __html: `(function(){try{var t=localStorage.getItem('cai-theme');if(!t){t=matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'}document.documentElement.setAttribute('data-theme',t)}catch(e){}})()` }} />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
        <Analytics />
      </head>
      <body>
        <a href="#main-content" className="skip-link">
          Skip to game
        </a>
        <ThemeProvider>
          <ErrorBoundary>
            <GameProvider>
              <PwaBoot />
              <main id="main-content" tabIndex={-1} className="h-full">
                {children}
              </main>
            </GameProvider>
          </ErrorBoundary>
        </ThemeProvider>
      </body>
    </html>
  );
}
