"use client";

import Link from "next/link";
import { useState } from "react";
import { Route, Table2, MapPin, Compass } from "lucide-react";
import {
  Notice,
  ExportButton,
  chipClass,
  todayStamp,
  exportWorkbook,
} from "./_shared";
import { loadHubExportData } from "./hub-export-action";
import { tripsToExportRows, TRIP_HEADERS } from "./trajetos/trajetos-client";
import { matrixToExportRows, MATRIX_HEADERS } from "./matriz/matriz-client";
import {
  stopsToExportRows,
  STOP_HEADERS,
  dwellStatsToExportRows,
  DWELL_STAT_HEADERS,
} from "./paragens/paragens-client";
import {
  computeRoutes,
  rotasToExportRows,
  ROTA_HEADERS,
} from "./rotas/rotas-client";

const CARDS = [
  {
    href: "/dashboard/trajetos",
    title: "Trajetos recentes",
    Icon: Route,
    desc: "Viagens entre locais conhecidos — origem, destino, duração, km e tempo parado. Com filtro de datas e pesquisa.",
  },
  {
    href: "/dashboard/matriz",
    title: "Matriz tempo / km",
    Icon: Table2,
    desc: "Tempo médio/mediano e km médio por par de locais, agregando stops e route_legs (todo o histórico).",
  },
  {
    href: "/dashboard/paragens",
    title: "Paragens",
    Icon: MapPin,
    desc: "Paragens detetadas (local, chegada/partida, tempo parado, pings) e o tempo médio parado por local.",
  },
  {
    href: "/dashboard/rotas",
    title: "Rotas",
    Icon: Compass,
    desc: "Estimativa de tempo total por rota — carga + viagem + descarga, com margem editável por rota.",
  },
] as const;

// Reuses the geometry of the PWA icon glyph (see gen-icons), monochrome.
function TruckGlyph({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 512 512"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <rect x="92" y="182" width="210" height="100" rx="10" />
      <path d="M298 282V230h34l24-28h36a12 12 0 0 1 12 12v68Z" />
      <circle cx="150" cy="300" r="30" />
      <circle cx="356" cy="300" r="30" />
    </svg>
  );
}

// Faint decorative road + truck, anchored right and clipped; the fade overlay
// keeps the left side (title) legible.
function HeaderScene() {
  return (
    <svg
      viewBox="0 0 400 130"
      preserveAspectRatio="xMaxYMid slice"
      className="absolute inset-0 h-full w-full text-black dark:text-white"
      aria-hidden="true"
    >
      <path
        d="M0 95 Q80 78 160 92 T400 85"
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
        opacity="0.15"
      />
      <path
        d="M0 108 Q90 96 200 106 T400 100"
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
        opacity="0.12"
      />
      <rect x="0" y="108" width="400" height="22" fill="currentColor" opacity="0.06" />
      <line
        x1="0"
        y1="119"
        x2="400"
        y2="119"
        stroke="currentColor"
        strokeWidth="1"
        strokeDasharray="10 8"
        opacity="0.18"
      />
      <g transform="translate(255,58)" opacity="0.22">
        <rect x="0" y="20" width="66" height="34" rx="3" fill="currentColor" />
        <path d="M66 54V34h14l11-12h13a5 5 0 0 1 5 5v27Z" fill="currentColor" />
        <circle cx="18" cy="58" r="9" fill="currentColor" />
        <circle cx="90" cy="58" r="9" fill="currentColor" />
        <circle cx="18" cy="58" r="3.5" fill="white" fillOpacity="0.5" />
        <circle cx="90" cy="58" r="3.5" fill="white" fillOpacity="0.5" />
      </g>
    </svg>
  );
}

export function DashboardHubClient() {
  const [busy, setBusy] = useState(false);
  const [anyError, setAnyError] = useState<string | null>(null);

  // "Exportar tudo" — one workbook, one sheet per section, at today's range.
  // The data is fetched only now (it used to load on every open of the hub).
  const exportAll = async () => {
    setBusy(true);
    setAnyError(null);
    try {
      const d = await loadHubExportData();
      if (d.anyError) setAnyError(d.anyError);
      await exportWorkbook(
        [
          {
            name: "Trajetos",
            rows: tripsToExportRows(d.trips),
            headers: TRIP_HEADERS,
          },
          {
            name: "Matriz",
            rows: matrixToExportRows(d.matrix),
            headers: MATRIX_HEADERS,
          },
          {
            name: "Paragens",
            rows: stopsToExportRows(d.stops),
            headers: STOP_HEADERS,
          },
          {
            name: "Tempo por local",
            rows: dwellStatsToExportRows(d.dwellStats),
            headers: DWELL_STAT_HEADERS,
          },
          {
            name: "Rotas",
            rows: rotasToExportRows(
              computeRoutes(d.routes, d.routeOverrides, d.defaultMargin),
            ),
            headers: ROTA_HEADERS,
          },
        ],
        `dashboard-completo-${todayStamp()}.xlsx`,
      );
    } catch (e) {
      setAnyError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6">
      {/* thin brand accent, monochrome */}
      <div className="mb-4 h-[3px] w-full rounded-full bg-gradient-to-r from-black/70 via-black/25 to-transparent dark:from-white/60 dark:via-white/20" />

      <div className="relative mb-8 overflow-hidden rounded-xl border border-black/10 bg-white/70 shadow-xs backdrop-blur-md dark:border-white/15 dark:bg-neutral-900/70">
        <HeaderScene />
        {/* fade the illustration out on the left so the title stays legible */}
        <div className="absolute inset-0 bg-gradient-to-r from-white via-white/70 to-transparent dark:from-black dark:via-black/70" />

        <header className="relative z-10 flex flex-wrap items-start justify-between gap-4 px-5 py-6 sm:px-7">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-black/10 bg-black/[.03] dark:border-white/15 dark:bg-white/[.05]">
              <TruckGlyph className="h-[22px] w-[22px] text-black/75 dark:text-white/75" />
            </span>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
              <p className="mt-0.5 text-sm text-black/50 dark:text-white/50">
                Uso interno · sem autenticação
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/dashboard/locations" className={chipClass}>
              Gerir locations
            </Link>
            <Link href="/dashboard/camioes" className={chipClass}>
              Gerir camiões
            </Link>
            <Link href="/dashboard/tfs-sheet" className={chipClass}>
              Folha TFS
            </Link>
            <Link href="/dashboard/azambuja-sheet" className={chipClass}>
              Folha Azambuja
            </Link>
            <ExportButton onClick={() => void exportAll()} disabled={busy}>
              {busy ? "A preparar…" : "Exportar tudo"}
            </ExportButton>
          </div>
        </header>
      </div>

      {anyError && (
        <div className="mb-8">
          <Notice>
            Erro a carregar dados para a exportação:{" "}
            <code className="font-mono">{anyError}</code>
          </Notice>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        {CARDS.map((c) => (
          <Link
            key={c.href}
            href={c.href}
            className="group rounded-xl border border-black/10 bg-white/70 p-5 shadow-xs backdrop-blur-md transition-all hover:border-black/25 hover:bg-white/90 dark:border-white/15 dark:bg-neutral-900/70 dark:hover:border-white/30 dark:hover:bg-neutral-900/90"
          >
            <div className="flex items-center gap-2.5">
              <c.Icon
                size={18}
                strokeWidth={1.75}
                className="shrink-0 text-black/35 transition-colors group-hover:text-black/65 dark:text-white/35 dark:group-hover:text-white/65"
              />
              <h2 className="text-lg font-medium">{c.title}</h2>
              <span className="ml-auto text-black/25 transition-transform group-hover:translate-x-0.5 dark:text-white/25">
                →
              </span>
            </div>
            <p className="mt-2 text-sm text-black/50 dark:text-white/50">
              {c.desc}
            </p>
          </Link>
        ))}
      </div>
    </main>
  );
}
