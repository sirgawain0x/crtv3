import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { cookies, headers } from "next/headers";
import "./globals.css";
import { Providers } from "./providers";
import Navbar from "@/components/Navbar";
import { cn } from "@/lib/utils/utils";
import { Toaster } from "@/components/ui/toaster";
import Footer from "@/components/Footer";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Analytics } from "@vercel/analytics/next";
import { LayoutClientChunks } from "@/components/LayoutClientChunks";
import { CreativeGuideChat } from "@/components/agent/CreativeGuideChat";
import { getLivepeerAiClientFeatureFlags } from "@/lib/livepeer/livepeer-ai-gating";
import { AD_FREE_COOKIE_NAME } from "@/lib/adsense/ad-free";

const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  preload: false,
  adjustFontFallback: true,
});

export const metadata: Metadata = {
  metadataBase: new URL("https://tv.creativeplatform.xyz"),
  title: "Creative TV",
  description: "The Way Content Should Be.",
  openGraph: {
    title: "Creative TV",
    description: "The Way Content Should Be.",
    siteName: "Creative TV",
    url: "https://tv.creativeplatform.xyz",
    images: [
      {
        url: "/images/Creative_TV_Logo.png",
        width: 500,
        height: 500,
        alt: "Creative TV Logo",
        type: "image/png",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Creative TV",
    description: "The Way Content Should Be.",
    images: ["/Creative_TV.png"],
  },
  other: {
    ...(process.env.NEXT_PUBLIC_BASE_APP_ID && { "base:app_id": process.env.NEXT_PUBLIC_BASE_APP_ID }),
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const headersList = await headers();
  const isEmbedRoute = headersList.get("x-crtv-embed-route") === "1";
  const isTvRoute = headersList.get("x-crtv-tv-route") === "1";
  const hideSiteChrome = isEmbedRoute || isTvRoute;
  const isAdFree = (await cookies()).get(AD_FREE_COOKIE_NAME)?.value === "1";
  const livepeerAiFeatures = getLivepeerAiClientFeatureFlags();

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="manifest" href="/manifest.json" />
        <link
          rel="preconnect"
          href="https://bridge.frameworks.network"
          crossOrigin=""
        />
        <meta name="theme-color" content="#000000" />
        <link
          rel="apple-touch-icon"
          href="/icons/CreativeTV_blur-192x192.png"
        />
        <link rel="icon" href="/favicon.ico" sizes="any" />
        <meta name="google-adsense-account" content="ca-pub-7793099436624372" />
        {!isEmbedRoute && !isAdFree ? (
          <script
            async
            src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-7793099436624372"
            crossOrigin="anonymous"
          />
        ) : null}
      </head>
      <body
        className={cn(
          inter.className,
          "min-h-screen bg-background antialiased"
        )}
        suppressHydrationWarning
      >
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "Organization",
                  name: "Creative Platform",
                  url: "https://creativeplatform.xyz/",
                  logo: "https://tv.creativeplatform.xyz/images/Creative_TV_Logo.png",
                },
                {
                  "@type": "WebApplication",
                  name: "Creative TV",
                  url: "https://tv.creativeplatform.xyz/",
                  applicationCategory: "MultimediaApplication",
                  operatingSystem: "Web",
                  description:
                    "Decentralized video hosting, livestreaming, and programmable IP for independent creators, fans, and brands.",
                  image: "https://tv.creativeplatform.xyz/images/Creative_TV_Logo.png",
                },
              ],
            }).replace(/</g, "\\u003c"),
          }}
        />
        <div id="alchemy-signer-iframe-container" style={{ display: "none" }} />
        <LayoutClientChunks />
        <Providers livepeerAiFeatures={livepeerAiFeatures}>
          <ErrorBoundary>
            {!hideSiteChrome ? <Navbar /> : null}
            <div className="min-h-screen flex flex-col">
              <main className="flex-1">{children}</main>
              {!hideSiteChrome ? <Footer /> : null}
            </div>
          </ErrorBoundary>
          {!hideSiteChrome ? <CreativeGuideChat /> : null}
        </Providers>
        <Toaster />
        <Analytics />
      </body>
    </html>
  );
}
