import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { Instrument_Sans, Schibsted_Grotesk } from "next/font/google";
import { CarritoProvider } from "@/components/carrito";
import { ContadorCarrito } from "@/components/contador-carrito";
import { MenuMovil } from "@/components/menu-movil";
import { Entradas } from "@/components/entradas";
import { FAMILIAS } from "@/lib/familias";
import { config } from "@/lib/config";
import { pesos } from "@/lib/tienda";
import { urlPublica } from "@/lib/url-publica";
import "./globals.css";

// Títulos: Schibsted Grotesk, apretada y segura. Texto: Instrument Sans.
const display = Schibsted_Grotesk({ subsets: ["latin"], weight: ["500", "600", "700"], variable: "--f-display", display: "swap" });
const texto = Instrument_Sans({ subsets: ["latin"], variable: "--f-texto", display: "swap" });

export const metadata: Metadata = {
  metadataBase: new URL(urlPublica()),
  title: { default: "GETAC · Sandalias, botas y pantuflas", template: "%s · GETAC" },
  description: "Sandalias de corcho, botas y pantuflas GETAC con envío gratis a todo México. Paga con tarjeta, meses, OXXO o SPEI con Mercado Pago.",
  applicationName: "GETAC",
  openGraph: { siteName: "GETAC", locale: "es_MX", type: "website", images: ["/marca/coleccion-pantuflas.jpg"] },
  twitter: { card: "summary_large_image" },
  formatDetection: { telephone: false },
};

/** Datos de la marca y del buscador para Google. */
const organizacion = {
  "@context": "https://schema.org",
  "@type": "Organization",
  name: "GETAC",
  url: urlPublica(),
  logo: `${urlPublica()}/marca/marca-getac.jpg`,
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#ffffff" };

function avisoEnvio(): string {
  const { costo, gratisDesde } = config.envio();
  if (!costo) return "Envío gratis a todo México";
  return gratisDesde != null ? `Envío gratis desde ${pesos(gratisDesde)} · si no, ${pesos(costo)}` : `Envío a todo México por ${pesos(costo)}`;
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-MX" className={`${display.variable} ${texto.variable}`} suppressHydrationWarning>
      <head>
        {/* Antes de pintar: con JavaScript vivo, las entradas al hacer scroll pueden esconderse. */}
        <script dangerouslySetInnerHTML={{ __html: "document.documentElement.classList.add('js')" }} />
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(organizacion) }} />
        <link rel="preconnect" href="https://m.media-amazon.com" />
      </head>
      <body>
        <CarritoProvider>
          <Entradas />
          <a href="#contenido" className="saltar">
            Ir al contenido
          </a>
          <div className="franja">
            <p>
              {avisoEnvio()} <span aria-hidden="true" className="punto-franja">·</span> <span className="franja-extra">Meses sin intereses, OXXO y SPEI con Mercado Pago</span>
            </p>
          </div>
          <header className="cabecera">
            <div className="marco cabecera-in">
              <div>
                <MenuMovil familias={FAMILIAS.map((f) => ({ slug: f.slug, nombre: f.nombre }))} />
                <nav className="cabecera-nav" aria-label="Categorías">
                  {FAMILIAS.map((f) => (
                    <Link key={f.slug} href={`/tienda?familia=${f.slug}`}>
                      {f.nombre}
                    </Link>
                  ))}
                  <Link href="/tienda">Todo</Link>
                </nav>
              </div>
              <Link href="/" className="logo" aria-label="GETAC, inicio">
                GETAC
              </Link>
              <div className="cabecera-acciones">
                <Link href="/cuenta" className="accion-cuenta">
                  Mi cuenta
                </Link>
                <ContadorCarrito />
              </div>
            </div>
          </header>
          <main id="contenido">{children}</main>
          <footer className="pie">
            <div className="marco pie-in">
              <div className="pie-marca">
                <span className="logo">GETAC</span>
                <p>Sandalias, botas y pantuflas con envío a todo México. Lo que ves aquí es lo que hay hoy en bodega.</p>
              </div>
              <nav className="pie-nav" aria-label="Tienda">
                <h2>Tienda</h2>
                {FAMILIAS.map((f) => (
                  <Link key={f.slug} href={`/tienda?familia=${f.slug}`}>
                    {f.nombre}
                  </Link>
                ))}
                <Link href="/tienda">Todo el calzado</Link>
              </nav>
              <nav className="pie-nav" aria-label="Tu pedido">
                <h2>Tu pedido</h2>
                <Link href="/carrito">Carrito</Link>
                <Link href="/cuenta">Mi cuenta y mis pedidos</Link>
              </nav>
              <div className="pie-nav">
                <h2>Pagos y envíos</h2>
                <p>Tarjeta de crédito o débito, meses sin intereses, OXXO y SPEI con Mercado Pago.</p>
                <p>{avisoEnvio()}.</p>
              </div>
            </div>
            <div className="marco pie-final">
              <small>© {new Date().getFullYear()} GETAC · Calzado</small>
              <small>Pagos seguros con Mercado Pago</small>
            </div>
          </footer>
        </CarritoProvider>
      </body>
    </html>
  );
}
