"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import {
  SortableTable,
  useDebouncedSearch,
  Notice,
  fmtDateTime,
  type Col,
} from "../_shared";

// «Nº móvel (GPS) → matrícula» (fleet_gps_numbers, migração 0047). O Plano de
// Cargas traz este nº na coluna MATRICULA; a folha da Azambuja usa-o para
// confirmar/corrigir a matrícula de cada rota.

export type GpsRow = {
  gps_number: string;
  plate: string;
  source: "importado" | "manual" | "aprendido";
  updated_at: string;
};

const SOURCE_LABEL: Record<GpsRow["source"], string> = {
  importado: "Importado",
  manual: "Manual",
  aprendido: "Aprendido",
};

const inputClass =
  "rounded-md border border-black/15 bg-white/75 px-2 py-1 text-sm backdrop-blur-xs dark:border-white/20 dark:bg-neutral-900/75";
const btnClass =
  "rounded-md bg-foreground px-3 py-1.5 text-sm font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-40";

type ImportResult = {
  imported: number;
  conflicts: { gps_number: string; plates: string[] }[];
  sheets: { name: string; pairs: number }[];
};

export function GpsSection({ rows, loadError }: { rows: GpsRow[]; loadError: string | null }) {
  const router = useRouter();
  const search = useDebouncedSearch();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [imp, setImp] = useState<ImportResult | null>(null);
  const [num, setNum] = useState("");
  const [plate, setPlate] = useState("");

  const filtered = useMemo(() => {
    const n = search.value.toLowerCase();
    return n
      ? rows.filter((r) => r.gps_number.includes(n) || r.plate.toLowerCase().includes(n))
      : rows;
  }, [rows, search.value]);

  const call = async (init: RequestInit, ok: (j: Record<string, unknown>) => void) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch("/api/fleet-gps", init);
      const j = (await res.json()) as Record<string, unknown>;
      if (!res.ok) throw new Error(String(j.error ?? `Erro ${res.status}`));
      ok(j);
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onImport = (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    void call({ method: "POST", body: fd }, (j) => {
      setImp(j as unknown as ImportResult);
      setFile(null);
    });
  };

  const onSave = (e: FormEvent) => {
    e.preventDefault();
    void call(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ gps_number: num, plate }),
      },
      () => {
        setMsg(`Gravado: ${num} → ${plate.toUpperCase()}.`);
        setNum("");
        setPlate("");
      },
    );
  };

  const onDelete = (r: GpsRow) => {
    if (!confirm(`Apagar ${r.gps_number} → ${r.plate}?`)) return;
    void call(
      {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ gps_number: r.gps_number }),
      },
      () => setMsg(`Apagado: ${r.gps_number}.`),
    );
  };

  const columns: Col<GpsRow>[] = [
    { key: "gps_number", label: "Nº móvel (GPS)", value: (r) => Number(r.gps_number) },
    {
      key: "plate",
      label: "Matrícula",
      value: (r) => r.plate,
      render: (r) => <span className="font-mono">{r.plate}</span>,
    },
    { key: "source", label: "Origem", value: (r) => SOURCE_LABEL[r.source] ?? r.source },
    {
      key: "updated_at",
      label: "Atualizado",
      value: (r) => new Date(r.updated_at).getTime(),
      render: (r) => fmtDateTime(r.updated_at),
    },
    {
      key: "del",
      label: "",
      value: () => null,
      render: (r) => (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDelete(r);
          }}
          className="text-xs text-black/40 hover:text-red-600 dark:text-white/40"
        >
          apagar
        </button>
      ),
    },
  ];

  return (
    <section className="mt-10">
      <h2 className="text-lg font-medium">
        Nº móvel (GPS) → matrícula{" "}
        <span className="text-sm font-normal text-black/40 dark:text-white/40">
          ({filtered.length}
          {search.value ? ` · “${search.value}”` : ""})
        </span>
      </h2>
      <p className="mt-1 mb-4 text-sm text-black/60 dark:text-white/60">
        O Plano de Cargas traz este nº na coluna MATRICULA. A Folha Azambuja usa
        esta tabela para confirmar a matrícula de cada rota (ou preenchê-la
        quando a folha diz «n/a»). Importa o <strong>Plano Mestre</strong>{" "}
        (folhas BANCO DE DADOS / CÉREBRO, coluna GPS) ou qualquer Excel com uma
        coluna «Nº Móvel» ou «GPS» e uma coluna «Matrícula». Os números que
        faltarem o app <strong>aprende</strong> sozinho com os planos.
      </p>

      {loadError && (
        <div className="mb-4">
          <Notice>
            Erro a carregar: <code className="font-mono">{loadError}</code> —
            confirma que a migração{" "}
            <code className="font-mono">0047_fleet_gps_numbers.sql</code> foi
            aplicada.
          </Notice>
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-end gap-x-8 gap-y-4 text-sm">
        <form onSubmit={onImport} className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-black/50 dark:text-white/50">Importar Excel</span>
            <input
              type="file"
              accept=".xlsx,.xlsm,.xls"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="text-sm"
            />
          </label>
          <button type="submit" disabled={!file || busy} className={btnClass}>
            {busy && file ? "A importar…" : "Importar"}
          </button>
        </form>

        <form onSubmit={onSave} className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-black/50 dark:text-white/50">Nº móvel</span>
            <input value={num} onChange={(e) => setNum(e.target.value)} className={`${inputClass} w-24`} placeholder="6546" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-black/50 dark:text-white/50">Matrícula</span>
            <input value={plate} onChange={(e) => setPlate(e.target.value)} className={`${inputClass} w-28`} placeholder="BB-77-EX" />
          </label>
          <button type="submit" disabled={!num || !plate || busy} className={btnClass}>
            Gravar
          </button>
        </form>

        <label className="flex flex-col gap-1">
          <span className="text-black/50 dark:text-white/50">Pesquisar</span>
          <input
            type="search"
            value={search.input}
            onChange={(e) => search.setInput(e.target.value)}
            placeholder="nº ou matrícula…"
            className={`${inputClass} w-48`}
          />
        </label>
      </div>

      {err && <p className="mb-3 text-sm text-red-600">{err}</p>}
      {msg && <p className="mb-3 text-sm text-green-700 dark:text-green-400">{msg}</p>}
      {imp && (
        <div className="mb-4 text-sm">
          <Notice>
            Importados <strong>{imp.imported}</strong> números
            {imp.sheets.length > 0 && ` (${imp.sheets.map((s) => `${s.name}: ${s.pairs}`).join(", ")})`}.
            {imp.conflicts.length > 0 && (
              <>
                {" "}
                Ignorados por terem mais de uma matrícula no ficheiro:{" "}
                {imp.conflicts.map((c) => `${c.gps_number} (${c.plates.join(" / ")})`).join(", ")} —
                grava-os à mão.
              </>
            )}
          </Notice>
        </div>
      )}

      {!loadError && (
        <SortableTable rows={filtered} columns={columns} initialSort={{ key: "gps_number", dir: "asc" }} />
      )}
    </section>
  );
}
