import type { Metadata } from "next";
import "./globals.css";
import TooltipLayer from "@/components/TooltipLayer";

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
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen flex flex-col font-sans">
        {children}
        <TooltipLayer />
      </body>
    </html>
  );
}
