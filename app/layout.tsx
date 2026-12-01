import type { ReactNode } from "react";
import "./globals.css";

export const metadata = { title: "CFB University Media OS" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <a href="/" className="brand">Media OS</a>
          <nav>
            <a href="/">Dashboard</a>
            <a href="/login">Sign in</a>
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
