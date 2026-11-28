import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Cifras",
  /* Área da banda, atrás de senha: fora do Google e do sitemap. */
  robots: { index: false, follow: false, nocache: true },
};

export default function CifrasLayout({ children }: { children: React.ReactNode }) {
  return children;
}
