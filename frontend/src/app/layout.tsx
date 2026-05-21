import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const jbMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono" });

export const metadata: Metadata = {
  title: "AiTranscriber",
  description: "A beautifully crafted local AI transcription tool using Whisper.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // We apply theme and accent via classes on <html> based on user settings,
  // but for now we default to dark and blue accent. The actual settings
  // sync will happen via a client component or useSettings hook in page.tsx
  return (
    <html lang="en" className="dark accent-blue theme-dark">
      <body className={`${inter.variable} ${jbMono.variable} min-h-screen flex flex-col font-sans`}>
        {children}
      </body>
    </html>
  );
}
