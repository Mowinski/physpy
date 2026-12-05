import type { Metadata } from "next";
import "./globals.css";
import { I18nProvider } from "@/lib/i18n";
import { AuthProvider } from "@/lib/auth";
import { Navbar } from "@/components/Navbar";
import { Footer } from "@/components/Footer";
import { AuthModal } from "@/components/AuthModal";

export const metadata: Metadata = {
  title: "PhysPy — Python + Mathcad + LaTeX Desktop Notebook",
  description:
    "Multi-platform desktop Python notebook for physics and engineering: live KaTeX math rendering, pint SI units, Pomiar uncertainty propagation, and shareable HTML reports.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pl" className="h-full antialiased">
      <body className="min-h-full flex flex-col bg-[#070b14] text-slate-200 selection:bg-sky-400/30 selection:text-sky-100">
        <I18nProvider>
          <AuthProvider>
            <Navbar />
            <main className="flex-1">{children}</main>
            <Footer />
            <AuthModal />
          </AuthProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
