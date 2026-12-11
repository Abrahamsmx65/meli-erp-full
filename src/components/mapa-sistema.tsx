"use client";

import Link from "next/link";
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  CircleDollarSign,
  Database,
  Handshake,
  Package,
  Plug,
  Receipt,
  RefreshCw,
  Settings,
  Ship,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Stethoscope,
  AlertTriangle,
  Tag,
  TrendingUp,
  Trophy,
  Warehouse,
  type LucideIcon,
} from "lucide-react";
import { seccionesDelMenu } from "@/components/menu-lateral";
import type { Rol } from "@/lib/acceso/roles";

/**
 * MAPA DEL SISTEMA de Inicio (dueño, 11-dic-2026, con una lámina de «backend
 * automatizado» de referencia: «que el ERP se vea visualmente más así, no la
 * paleta de colores o efectos, lo demás»). La misma composición de la
 * lámina con lo que el ERP ya es:
 *
 *   FUENTES  →  NÚCLEO (módulos = secciones del menú)  →  RESULTADOS
 *               base de datos · automatización · integraciones
 *   franja de abajo: acceso al sistema (diagnóstico, pendientes…)
 *
 * Con la paleta y las tarjetas de siempre (sin degradados ni sombras
 * nuevas). Los módulos salen de `seccionesDelMenu(rol)`: una pantalla nueva
 * del menú aparece aquí sola. Los resultados son las cifras del rango del
 * filtro de fechas que la página ya calculó; aquí no se calcula nada.
 */

export type IconoResultado = "venta" | "unidades" | "pedidos" | "precio" | "utilidad" | "canal";

export interface ResultadoMapa {
  icono: IconoResultado;
  titulo: string;
  valor: string;
  nota?: string;
  tono?: "neutro" | "bien" | "critico";
  href?: string;
}

const ICONO_RESULTADO: Record<IconoResultado, LucideIcon> = {
  venta: CircleDollarSign,
  unidades: Package,
  pedidos: Receipt,
  precio: Tag,
  utilidad: TrendingUp,
  canal: Trophy,
};

interface Fuente {
  nombre: string;
  linea: string;
  href: string;
  icono: LucideIcon;
}

/** De dónde llega todo; cada una abre la pantalla donde se ve o se conecta. */
const FUENTES: Fuente[] = [
  { nombre: "Mercado Libre", linea: "Calzado: ventas, Full y publicaciones", href: "/sincronizar", icono: Handshake },
  { nombre: "Fundas", linea: "Cuenta de YAPANIZCEL en MELI", href: "/yapanizcel/ventas", icono: Smartphone },
  { nombre: "Amazon", linea: "Pedidos, FBA y publicidad", href: "/amazon/ventas", icono: ShoppingCart },
  { nombre: "TikTok Shop", linea: "Pedidos, kardex, LIVE y pagos", href: "/tiktok/ventas", icono: ShoppingBag },
  { nombre: "Bodegas", linea: "Industher, Caseshop y EnvioPack", href: "/inventario", icono: Warehouse },
  { nombre: "China", linea: "Proformas, packing lists y BL", href: "/contenedores", icono: Ship },
];

const PILARES = ["Ventas en vivo", "Inventario al día", "Compras a China", "Ganancia real"];

const INTEGRACIONES = [
  "Mercado Libre",
  "Amazon",
  "TikTok Shop",
  "Industher",
  "Google Drive",
  "Google Sheets",
  "Supabase",
  "Vercel",
];

const ACCESOS: { titulo: string; linea: string; href: string; icono: LucideIcon }[] = [
  { titulo: "Sincronización", linea: "Traer datos de las plataformas", href: "/sincronizar", icono: RefreshCw },
  { titulo: "Diagnóstico", linea: "Qué está mal o incompleto", href: "/salud", icono: Stethoscope },
  { titulo: "Pendientes", linea: "Lo que falta resolver", href: "/pendientes", icono: AlertTriangle },
  { titulo: "Configuración", linea: "Parámetros y conexiones", href: "/ajustes", icono: Settings },
];

/** Cuántas pantallas enseña cada módulo antes de «Ver N más». */
const VISIBLES = 5;

export function MapaSistema({
  rol = "dueño",
  resultados,
  periodo,
}: {
  rol?: Rol;
  resultados: ResultadoMapa[];
  /** «hoy», «en diciembre»… (el rango del filtro de fechas) */
  periodo: string;
}) {
  // «Sistema» va en la franja de abajo, no como módulo.
  const modulos = seccionesDelMenu(rol).filter((s) => s.titulo !== "Sistema");

  return (
    <section aria-label="Mapa del sistema" className="flex flex-col gap-4">
      <div className="mapa-rejilla">
        {/* ── FUENTES ───────────────────────────────────────────── */}
        <div className="mapa-columna">
          <CabezaColumna titulo="Todo llega aquí" linea="Cada fuente se sincroniza sola" />
          {FUENTES.map((f) => (
            <Link key={f.nombre} href={f.href} className="tarjeta mapa-ficha">
              <IconoRedondo icono={f.icono} />
              <span className="min-w-0">
                <span className="block text-[13px] font-semibold leading-tight">{f.nombre}</span>
                <span className="texto-tenue block text-xs leading-snug">{f.linea}</span>
              </span>
            </Link>
          ))}
        </div>

        <Flechas />

        {/* ── NÚCLEO ────────────────────────────────────────────── */}
        <div className="flex min-w-0 flex-col gap-3">
          <div className="tarjeta px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
              <div className="flex items-center gap-2.5">
                <IconoRedondo icono={Database} />
                <div>
                  <div className="text-[15px] font-semibold leading-tight">GETAC · el centro del negocio</div>
                  <div className="texto-tenue text-xs">Un solo sistema para vender, surtir y comprar</div>
                </div>
              </div>
              <ul className="flex flex-wrap gap-x-4 gap-y-1">
                {PILARES.map((p) => (
                  <li key={p} className="flex items-center gap-1.5 text-xs font-medium">
                    <CheckCircle2 aria-hidden="true" size={14} style={{ color: "var(--estado-bien)" }} />
                    {p}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="mapa-modulos">
            {modulos.map((m) => {
              const Icono = m.icono;
              const primeras = m.entradas.slice(0, VISIBLES);
              const resto = m.entradas.slice(VISIBLES);
              return (
                <div key={m.titulo} className="tarjeta flex flex-col px-3 py-3">
                  <div className="flex flex-col items-center gap-1.5 text-center">
                    <span className="mapa-icono-cuadro" aria-hidden="true">
                      <Icono size={18} />
                    </span>
                    <span className="text-[12px] font-semibold tracking-wide uppercase">{m.titulo}</span>
                  </div>
                  <ul className="mt-2.5 flex flex-col gap-1">
                    {primeras.map((e) => (
                      <EnlaceModulo key={e.href} href={e.href} texto={e.texto} ayuda={e.ayuda} />
                    ))}
                  </ul>
                  {resto.length ? (
                    <details className="mt-1">
                      <summary className="enlace cursor-pointer text-xs">Ver {resto.length} más</summary>
                      <ul className="mt-1 flex flex-col gap-1">
                        {resto.map((e) => (
                          <EnlaceModulo key={e.href} href={e.href} texto={e.texto} ayuda={e.ayuda} />
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </div>
              );
            })}
          </div>

          <Barra icono={Database} titulo="Base de datos central" linea="Todo conectado en Supabase. Siempre al día, siempre a la mano." />
          <Barra
            icono={Bot}
            titulo="Capa de automatización"
            linea="Sincroniza ventas, inventario y pagos, arma cortes y etiquetas y manda los correos sin que nadie lo pida."
          />
          <div className="tarjeta px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="flex items-center gap-2 text-[13px] font-semibold">
                <Plug aria-hidden="true" size={16} style={{ color: "var(--acento)" }} />
                Integraciones
              </span>
              <ul className="flex flex-wrap gap-1.5">
                {INTEGRACIONES.map((i) => (
                  <li key={i} className="mapa-chip">
                    {i}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        <Flechas />

        {/* ── RESULTADOS ────────────────────────────────────────── */}
        <div className="mapa-columna">
          <CabezaColumna titulo="Resultados" linea={`Todos los canales · ${periodo}`} />
          {resultados.map((r) => {
            const contenido = <ResultadoFicha r={r} />;
            return r.href ? (
              <Link key={r.titulo} href={r.href} className="tarjeta mapa-ficha">
                {contenido}
              </Link>
            ) : (
              <div key={r.titulo} className="tarjeta mapa-ficha">
                {contenido}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── FRANJA DE ABAJO ─────────────────────────────────────── */}
      <div className="tarjeta mapa-franja">
        {ACCESOS.map((a) => (
          <Link key={a.href} href={a.href} className="mapa-franja-item">
            <IconoRedondo icono={a.icono} />
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold leading-tight">{a.titulo}</span>
              <span className="texto-tenue block text-xs">{a.linea}</span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function CabezaColumna({ titulo, linea }: { titulo: string; linea: string }) {
  return (
    <div className="px-1 pb-0.5">
      <div className="text-[12px] font-semibold tracking-wide uppercase" style={{ color: "var(--acento)" }}>
        {titulo}
      </div>
      <div className="texto-tenue text-xs">{linea}</div>
    </div>
  );
}

function IconoRedondo({ icono: Icono }: { icono: LucideIcon }) {
  return (
    <span className="mapa-icono-redondo" aria-hidden="true">
      <Icono size={17} />
    </span>
  );
}

function EnlaceModulo({ href, texto, ayuda }: { href: string; texto: string; ayuda?: string }) {
  return (
    <li className="flex items-start gap-1.5 text-[12.5px] leading-snug">
      <span aria-hidden="true" className="texto-tenue">
        •
      </span>
      <Link href={href} title={ayuda} className="mapa-enlace">
        {texto}
      </Link>
    </li>
  );
}

function Barra({ icono: Icono, titulo, linea }: { icono: LucideIcon; titulo: string; linea: string }) {
  return (
    <div className="tarjeta flex items-center justify-center gap-3 px-4 py-2.5 text-center">
      <Icono aria-hidden="true" size={18} style={{ color: "var(--acento)" }} className="shrink-0" />
      <span className="min-w-0">
        <span className="block text-[13px] font-semibold">{titulo}</span>
        <span className="texto-tenue block text-xs">{linea}</span>
      </span>
    </div>
  );
}

function ResultadoFicha({ r }: { r: ResultadoMapa }) {
  const color = r.tono === "critico" ? "var(--critico-texto)" : r.tono === "bien" ? "var(--exito-texto)" : "var(--ink-1)";
  return (
    <>
      <IconoRedondo icono={ICONO_RESULTADO[r.icono]} />
      <span className="min-w-0">
        <span className="texto-tenue block text-xs leading-tight">{r.titulo}</span>
        <span className="cifra block truncate text-[17px] font-semibold leading-snug" style={{ color }} title={r.valor}>
          {r.valor}
        </span>
        {r.nota ? <span className="texto-tenue block text-[11.5px] leading-snug">{r.nota}</span> : null}
      </span>
    </>
  );
}

/** Las flechas entre columnas (solo en pantallas anchas, donde van lado a lado). */
function Flechas() {
  return (
    <div className="mapa-flechas" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <ArrowRight key={i} size={16} />
      ))}
    </div>
  );
}
