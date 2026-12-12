"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Notice, chipClass } from "../_shared";
import { EXPECTED_COLUMNS } from "@/lib/azambuja-sheet/match";

type Summary = {
  planRows?: number;
  total: number;
  ok: number;
  review: number;
  kept: number;
  twin?: number;
  swap: number;
  swapOutOfWindow: number;
  plateTypo: number;
  passthrough: number;
  routes: number;
  routesOk: number;
  dayStops: number;
  warehouse?: { linked: number; plateFixes: number; agree: number; disagree: number; blank: number };
  planPlateFixes?: number;
  planPlateDisagree?: number;
  planGps?: {
    routes: number;
    translated: number;
    tableMissing: boolean;
    suggested: { gps_number: string; plate: string }[];
  };
};

/**
 * A «nº móvel → matrícula» pair the GPS supports for this day. Not saved on its
 * own — trucks get swapped (Torres Novas / Vialonga fill in), so the admin
 * confirms it.
 */
function GpsSuggestion({ gps_number, plate }: { gps_number: string; plate: string }) {
  const [state, setState] = useState<"idle" | "busy" | "saved" | "error">("idle");
  const [msg, setMsg] = useState<string | null>(null);
  async function save() {
    setState("busy");
    setMsg(null);
    try {
      const res = await fetch("/api/fleet-gps", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ gps_number, plate }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `Erro ${res.status}`);
      setState("saved");
    } catch (e) {
      setState("error");
      setMsg(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <span className="mr-3 inline-flex items-center gap-1">
      <span className="font-mono">
        {gps_number} → {plate}
      </span>
      {state === "saved" ? (
        <span className="text-green-700 dark:text-green-400">gravado ✓</span>
      ) : (
        <button
          type="button"
          onClick={save}
          disabled={state === "busy"}
          className="rounded border border-black/20 px-1.5 text-xs hover:bg-black/5 disabled:opacity-50 dark:border-white/20 dark:hover:bg-white/10"
        >
          {state === "busy" ? "A gravar…" : "Gravar"}
        </button>
      )}
      {msg && <span className="text-red-600">{msg}</span>}
    </span>
  );
}

type Result = {
  filename: string;
  fileBase64: string;
  day: string;
  summary: Summary;
  relatorio?: { used: boolean; sheetRoutes: number; reportRoutes: number; common: number; warning?: string };
};

type CleanResult = {
  filename: string;
  fileBase64: string;
  summary: { rows: number; routes: number; removedColumns: string[]; keptColumns: number };
};

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function download(base64: string, filename: string) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: XLSX_MIME }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function AzambujaSheetClient() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const planoRef = useRef<HTMLInputElement>(null);
  const [plano, setPlano] = useState<File | null>(null);
  const relatorioRef = useRef<HTMLInputElement>(null);
  const [relatorio, setRelatorio] = useState<File | null>(null);
  const [day, setDay] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  async function process() {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const body = new FormData();
      body.append("file", file);
      if (plano) body.append("plano", plano);
      if (relatorio) body.append("relatorio", relatorio);
      if (day) body.append("day", day);
      const res = await fetch("/api/azambuja-sheet", { method: "POST", body });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error ?? `Erro ${res.status}.`);
        return;
      }
      setResult(json as Result);
      download((json as Result).fileBase64, (json as Result).filename);
    } catch {
      setError("Falha de rede ao processar o ficheiro.");
    } finally {
      setBusy(false);
    }
  }

  // aviso quando o nome do ficheiro sugere que foi para o campo errado
  const looksRelatorio = (f: File | null) => !!f && /relat/i.test(f.name);
  const looksPlano = (f: File | null) => !!f && /plano|carga/i.test(f.name);
  const looksFolha = (f: File | null) => !!f && /hor[aá]rio/i.test(f.name);
  const wrongSlot: string[] = [];
  if (looksRelatorio(file) || looksRelatorio(plano))
    wrongSlot.push(
      "O relatório diário parece estar no campo errado — deve ir em «Relatório diário do armazém».",
    );
  if (looksFolha(plano) || looksFolha(relatorio) || looksPlano(relatorio))
    wrongSlot.push(
      "Um dos ficheiros parece estar no campo errado — a folha de horários vai em «Ficheiro .xlsx».",
    );

  // ---- «Exportar para envio» (folha já revista → ficheiro limpo) ----------
  const cleanRef = useRef<HTMLInputElement>(null);
  const [cleanFile, setCleanFile] = useState<File | null>(null);
  const [cleanBusy, setCleanBusy] = useState(false);
  const [cleanError, setCleanError] = useState<string | null>(null);
  const [cleanResult, setCleanResult] = useState<CleanResult | null>(null);

  async function exportClean() {
    if (!cleanFile || cleanBusy) return;
    setCleanBusy(true);
    setCleanError(null);
    setCleanResult(null);
    try {
      const body = new FormData();
      body.append("file", cleanFile);
      const res = await fetch("/api/azambuja-sheet/clean", { method: "POST", body });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCleanError(json.error ?? `Erro ${res.status}.`);
        return;
      }
      setCleanResult(json as CleanResult);
      download((json as CleanResult).fileBase64, (json as CleanResult).filename);
    } catch {
      setCleanError("Falha de rede ao gerar o ficheiro para envio.");
    } finally {
      setCleanBusy(false);
    }
  }

  function reset() {
    setFile(null);
    setPlano(null);
    if (planoRef.current) planoRef.current.value = "";
    setRelatorio(null);
    if (relatorioRef.current) relatorioRef.current.value = "";
    setDay("");
    setError(null);
    setResult(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Folha Azambuja
          </h1>
          <p className="mt-1 text-sm text-black/50 dark:text-white/50">
            Uso interno · sem autenticação · rotas da Azambuja
          </p>
        </div>
        <Link href="/dashboard" className={chipClass}>
          ← Dashboard
        </Link>
      </header>

      <div className="mb-6">
        <Notice>
          Carrega a folha de rotas de <strong>um dia</strong> (estrutura ROTA /
          N_LOJA / MATRICULA). O ficheiro é processado e devolvido na hora — nada
          é guardado entre carregamentos.
        </Notice>
      </div>

      <section className="rounded-xl border border-black/10 bg-white/70 p-5 shadow-xs backdrop-blur-md dark:border-white/15 dark:bg-neutral-900/70">
        <label className="flex flex-col gap-2 text-sm">
          <span className="font-medium">Ficheiro .xlsx</span>
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setError(null);
              setResult(null);
            }}
            className="text-sm file:mr-3 file:rounded-md file:border file:border-black/15 file:bg-white/75 file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-white dark:file:border-white/20 dark:file:bg-neutral-900/75 dark:hover:file:bg-neutral-900"
          />
        </label>

        <label className="mt-4 flex flex-col gap-2 text-sm">
          <span className="font-medium">
            Plano de Cargas .xlsx{" "}
            <span className="font-normal text-black/50 dark:text-white/50">
              (opcional — mesmo dia; usa a hora prevista e a carga de cada
              linha para escolher a paragem certa)
            </span>
          </span>
          <input
            ref={planoRef}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => {
              setPlano(e.target.files?.[0] ?? null);
              setError(null);
              setResult(null);
            }}
            className="text-sm file:mr-3 file:rounded-md file:border file:border-black/15 file:bg-white/75 file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-white dark:file:border-white/20 dark:file:bg-neutral-900/75 dark:hover:file:bg-neutral-900"
          />
        </label>

        <label className="mt-4 flex flex-col gap-2 text-sm">
          <span className="font-medium">
            Relatório diário do armazém .xlsx{" "}
            <span className="font-normal text-black/50 dark:text-white/50">
              (opcional — mesmo dia; corrige a matrícula, escolhe a visita ao
              pátio que contém a carga real e acrescenta a coluna «Armazém» para
              comparar. As horas na folha continuam a ser a entrada e a saída do
              pátio)
            </span>
          </span>
          <input
            ref={relatorioRef}
            type="file"
            accept=".xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => {
              setRelatorio(e.target.files?.[0] ?? null);
              setError(null);
              setResult(null);
            }}
            className="text-sm file:mr-3 file:rounded-md file:border file:border-black/15 file:bg-white/75 file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-white dark:file:border-white/20 dark:file:bg-neutral-900/75 dark:hover:file:bg-neutral-900"
          />
        </label>

        <label className="mt-4 flex flex-col gap-2 text-sm">
          <span className="font-medium">
            Dia de serviço{" "}
            <span className="font-normal text-black/50 dark:text-white/50">
              (opcional — deteta-se da coluna «Dia Serviço», do nome da folha ou
              do ficheiro; preenche aqui se a ferramenta não conseguir)
            </span>
          </span>
          <input
            type="date"
            value={day}
            onChange={(e) => setDay(e.target.value)}
            className="w-44 rounded-md border border-black/15 bg-white/75 px-3 py-1.5 text-sm dark:border-white/20 dark:bg-neutral-900/75"
          />
        </label>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void process()}
            disabled={!file || busy}
            className="rounded-md bg-foreground px-4 py-2 text-sm font-medium text-background transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "A processar…" : "Processar e descarregar"}
          </button>
          <button
            type="button"
            onClick={reset}
            className={chipClass}
            disabled={busy || !(file || plano || relatorio || day || result || error)}
          >
            Limpar
          </button>
        </div>

        {!busy && !file && (plano || relatorio) && (
          <p className="mt-3 text-sm text-amber-700 dark:text-amber-300">
            Falta a folha de horários no primeiro campo («Ficheiro .xlsx») —
            sem ela não dá para processar.
          </p>
        )}
        {wrongSlot.map((w) => (
          <p key={w} className="mt-3 text-sm text-amber-700 dark:text-amber-300">
            {w}
          </p>
        ))}

        {error && (
          <div className="mt-4 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {result && (
          <div className="mt-5 rounded-lg border border-black/10 bg-black/[.02] p-4 text-sm dark:border-white/15 dark:bg-white/[.03]">
            <p className="font-medium">
              Dia {result.day} · {result.summary.total} linhas ·{" "}
              {result.summary.routesOk}/{result.summary.routes} rotas OK
              {result.summary.planRows ? ` · ${result.summary.planRows} ligadas ao plano` : ""}
            </p>
            <ul className="mt-2 space-y-1 text-black/70 dark:text-white/70">
              <li>
                <span className="font-medium text-green-700 dark:text-green-400">
                  OK:
                </span>{" "}
                {result.summary.ok}
              </li>
              {result.summary.kept > 0 && (
                <li>
                  <span className="font-medium text-teal-700 dark:text-teal-400">
                    ✅ Já preenchido (mantido):
                  </span>{" "}
                  {result.summary.kept} (linha veio com Chegada e Saída — passou
                  intacta, sem matching
                  {result.summary.twin
                    ? `; ${result.summary.twin} vinham vazias e herdaram as horas da linha preenchida da mesma loja, seguida na rota`
                    : ""}
                  )
                </li>
              )}
              {result.summary.swap > 0 && (
                <li>
                  <span className="font-medium text-blue-700 dark:text-blue-400">
                    🔄 Possível troca de viatura:
                  </span>{" "}
                  {result.summary.swap} (matrícula sugerida + horas; confirmar)
                </li>
              )}
              {result.summary.swapOutOfWindow > 0 && (
                <li>
                  <span className="font-medium text-orange-700 dark:text-orange-400">
                    🔄❗ Possível troca (fora da janela):
                  </span>{" "}
                  {result.summary.swapOutOfWindow} (fora da margem de ±3h;
                  confirmar com cuidado)
                </li>
              )}
              {result.summary.plateTypo > 0 && (
                <li>
                  <span className="font-medium text-violet-700 dark:text-violet-400">
                    🔤 Possível erro de matrícula:
                  </span>{" "}
                  {result.summary.plateTypo} (matrícula corrigida a 1 caractere +
                  horas; erro de transcrição, não troca — confirmar)
                </li>
              )}
              <li>
                <span className="font-medium text-amber-700 dark:text-amber-400">
                  ⚠️ Rever manualmente:
                </span>{" "}
                {result.summary.review}
              </li>
              {result.relatorio?.warning && (
                <li className="text-red-700 dark:text-red-300">⚠️ {result.relatorio.warning}</li>
              )}
              {result.summary.warehouse && (
                <li>
                  <span className="font-medium">🏭 Relatório do armazém:</span>{" "}
                  {result.summary.warehouse.linked} linhas ligadas ·{" "}
                  {result.summary.warehouse.plateFixes} rotas com matrícula corrigida · pátio:{" "}
                  {result.summary.warehouse.agree} batem com a carga real,{" "}
                  {result.summary.warehouse.disagree} não batem (Rever),{" "}
                  {result.summary.warehouse.blank} sem visita GPS
                </li>
              )}
              {result.summary.planGps && result.summary.planGps.routes > 0 && (
                <li>
                  <span className="font-medium">🚚 Matrícula do plano:</span>{" "}
                  {result.summary.planGps.tableMissing ? (
                    <>
                      tabela «nº móvel → matrícula» ainda não existe — aplica a
                      migração 0047 e importa-a em{" "}
                      <Link href="/dashboard/camioes" className="underline">
                        Camiões
                      </Link>
                      .
                    </>
                  ) : (
                    <>
                      {result.summary.planGps.translated}/{result.summary.planGps.routes} nº móveis
                      traduzidos · {result.summary.planPlateFixes ?? 0} rotas com a matrícula do
                      plano · {result.summary.planPlateDisagree ?? 0} com matrícula diferente
                      (aviso em Real)
                      {(result.summary.planGps.suggested?.length ?? 0) > 0 && (
                        <div className="mt-1">
                          Nº móveis novos que o GPS confirma neste dia — confirma antes de
                          gravar (pode ter havido troca de viatura):{" "}
                          {result.summary.planGps.suggested.map((s) => (
                            <GpsSuggestion key={s.gps_number} {...s} />
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </li>
              )}
              <li className="text-black/50 dark:text-white/50">
                {result.summary.dayStops} paragens nossas nesse dia
                {result.summary.passthrough > 0
                  ? ` · ${result.summary.passthrough} linhas vazias ignoradas`
                  : ""}
              </li>
            </ul>
            <button
              type="button"
              onClick={() => download(result.fileBase64, result.filename)}
              className="mt-3 rounded-md border border-black/15 bg-white/75 px-3 py-1.5 text-sm font-medium hover:bg-white dark:border-white/20 dark:bg-neutral-900/75 dark:hover:bg-neutral-900"
            >
              Descarregar novamente
            </button>
          </div>
        )}
      </section>

      <section className="mt-6 rounded-xl border border-black/10 bg-white/70 p-5 shadow-xs backdrop-blur-md dark:border-white/15 dark:bg-neutral-900/70">
        <h2 className="text-base font-semibold">Exportar para envio</h2>
        <p className="mt-1 text-sm text-black/60 dark:text-white/60">
          Depois de rever e corrigir no Excel o ficheiro descarregado acima,
          carrega-o aqui. Recebes o ficheiro pronto para o email:{" "}
          <strong>sem</strong> as colunas Confiança, Real, Dia Serviço e Armazém,{" "}
          <strong>sem</strong> as colunas técnicas ocultas e{" "}
          <strong>sem</strong> cores de alerta, ordenado por <strong>ROTA</strong>,
          com <strong>tudo convertido para número</strong> (horas como datas
          reais) e as colunas <strong>F N O P Q W X</strong> já ocultas (Hora
          Executar, RV, CICLO, TIPO, BRINQ. 1 PAL, BCK 1 PAL e BRINQ. 1/2 PAL). As tuas correções
          (horas, matrículas) ficam todas. Não é preciso mexer em nada à mão.
        </p>
        <label className="mt-4 flex flex-col gap-2 text-sm">
          <span className="font-medium">Ficheiro revisto .xlsx</span>
          <input
            ref={cleanRef}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => {
              setCleanFile(e.target.files?.[0] ?? null);
              setCleanError(null);
              setCleanResult(null);
            }}
            className="text-sm file:mr-3 file:rounded-md file:border file:border-black/15 file:bg-white/75 file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-white dark:file:border-white/20 dark:file:bg-neutral-900/75 dark:hover:file:bg-neutral-900"
          />
        </label>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void exportClean()}
            disabled={!cleanFile || cleanBusy}
            className="rounded-md bg-foreground px-4 py-2 text-sm font-medium text-background transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {cleanBusy ? "A gerar…" : "Gerar ficheiro para envio"}
          </button>
          {cleanResult && (
            <button
              type="button"
              onClick={() => download(cleanResult.fileBase64, cleanResult.filename)}
              className={chipClass}
            >
              Descarregar novamente
            </button>
          )}
        </div>
        {cleanError && (
          <div className="mt-4 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">
            {cleanError}
          </div>
        )}
        {cleanResult && (
          <p className="mt-4 text-sm text-black/70 dark:text-white/70">
            <strong>{cleanResult.filename}</strong> · {cleanResult.summary.rows} linhas ·{" "}
            {cleanResult.summary.routes} rotas
            {cleanResult.summary.removedColumns.length > 0
              ? ` · removidas: ${cleanResult.summary.removedColumns.join(", ")}`
              : " · nenhuma coluna interna encontrada"}
          </p>
        )}
      </section>

      <section className="mt-8 text-sm text-black/60 dark:text-white/60">
        <h2 className="mb-2 font-medium text-black/80 dark:text-white/80">
          Como funciona
        </h2>
        <ol className="list-decimal space-y-1.5 pl-5">
          <li>
            Linhas que já vêm com <strong>Hora Chegada e Hora Saida</strong>{" "}
            preenchidas não são re-emparelhadas — os valores do utilizador são
            mantidos (só re-formatados para <strong>DD-MM-AAAA HH:MM</strong>,
            para a folha ficar toda igual). Ficam{" "}
            <strong>✅ Já preenchido (mantido)</strong>, distinto de{" "}
            <strong>OK</strong> (valor calculado por nós). Se a mesma loja vem
            repetida seguida na rota e uma das linhas vem preenchida, a outra
            (vazia) fica com as mesmas horas — é a mesma paragem.
          </li>
          <li>
            As restantes linhas são agrupadas por <strong>(ROTA, N_LOJA)</strong>.
            A mesma loja repetida na rota (C + D, ou duas linhas C) é a{" "}
            <strong>mesma paragem física</strong> — as duas linhas ficam com a
            mesma Chegada/Saída. Uma ROTA pertence a <strong>um só dia</strong>;
            se o ficheiro trouxer a mesma ROTA em datas diferentes (coluna «Dia
            Serviço»), a ferramenta recusa em vez de misturar.
          </li>
          <li>
            A janela de pesquisa de paragens é o <strong>dia da folha</strong>{" "}
            (00:00–24:00). <strong>Só</strong> um CICLO com marca explícita{" "}
            <code>-1</code> (começa na véspera, «20:00-1 | …») ou <code>+1</code>{" "}
            (acaba no dia seguinte, «… | 00:30+1») é que alarga a janela para
            esse dia vizinho (+3h de folga). Ciclos de mesmo dia («02:00 |
            14:00») ou de texto livre («Noturno», «Partenariados») ficam
            presos ao dia da folha — uma paragem cuja chegada <em>ou</em> saída
            já seja do dia seguinte não é atribuída a essas linhas (fica em
            Rever). Exceção: numa rota de texto livre com linhas já preenchidas
            fora do dia (por exemplo na véspera às 23:34), a janela alarga até
            essas horas (±3h).
          </li>
          <li>
            Usa-se a <strong>MATRICULA</strong> já preenchida: para cada loja
            da rota, procura-se a <strong>paragem dessa viatura no mesmo código
            de loja</strong> (por hora de chegada, ignorando hífens na
            matrícula; a viatura é a mesma frota em todas as contas). As
            paragens em armazéns/oficinas que não estão na folha, e a ordem de
            condução, são ignoradas.
          </li>
          <li>
            <strong>🔄 Possível troca de viatura</strong>: se a matrícula da
            rota não cobrir uma paragem mas outra viatura tiver estado nessa
            loja a uma hora plausível (±3h da janela do CICLO), sugere-se essa
            matrícula + horas. Rotas concorrentes em veículos <em>sem</em> GPS
            nosso são ignoradas; havendo mais que uma alternativa real, fica em
            Rever. A variante <strong>🔄❗ fora da janela</strong> aparece quando
            a paragem é a única hipótese mas cai fora da margem habitual. Se{" "}
            <strong>não houver GPS nosso da viatura planeada</strong> a cobrir a
            janela da entrega (o caso da frota nova sem histórico), não se
            sugere nada — fica <strong>⚠️ Rever manualmente</strong> com nota de{" "}
            <em>sem cobertura GPS</em>.
          </li>
          <li>
            <strong>🔤 Possível erro de matrícula</strong>: se a MATRICULA da
            folha não tiver <em>nenhum</em> dado GPS nosso e existir{" "}
            <strong>exatamente uma</strong> matrícula com GPS real a{" "}
            <strong>1 caractere de diferença</strong> que fez mesmo a rota (pelo
            menos 2–3 lojas seguidas conferem no código e na hora), sugere-se
            essa matrícula corrigida + horas — erro de transcrição, não troca de
            viatura.
          </li>
          <li>
            Sem correspondência clara: <strong>⚠️ Rever manualmente</strong>, com
            a coluna <strong>Real</strong> a mostrar o que os nossos dados dizem
            para a matrícula dessa rota nesse dia (loja + horas).
          </li>
        </ol>
        <p className="mt-3">
          O ficheiro devolvido traz <strong>Hora Chegada</strong> /{" "}
          <strong>Hora Saida</strong> preenchidas com{" "}
          <strong>data + hora de Lisboa</strong> (DD-MM-AAAA HH:MM:SS, com os
          segundos reais do GPS — os ciclos atravessam a meia-noite, a hora
          sozinha seria ambígua) e as colunas{" "}
          <strong>Confiança</strong>, <strong>Real</strong> e{" "}
          <strong>Dia Serviço</strong> (para poder recarregar o ficheiro
          conferido sem ambiguidade quanto ao dia). A <strong>MATRICULA</strong>{" "}
          só é reescrita quando há sugestão de troca.
        </p>
        <p className="mt-3">
          <strong>Cores no Excel</strong> (protótipo): as células{" "}
          <strong>Hora Chegada</strong> / <strong>Hora Saida</strong> ficam a{" "}
          <span className="rounded bg-amber-200 px-1 dark:text-black">amarelo</span>{" "}
          enquanto vazias numa linha <strong>⚠️ Rever manualmente</strong> — ou
          se apagares por engano uma hora que já tínhamos preenchido. Linhas de
          sugestão (troca / troca fora da janela / erro de matrícula) ficam com a{" "}
          <strong>MATRICULA</strong> + <strong>Confiança</strong> a{" "}
          <span className="rounded bg-red-300 px-1 dark:text-black">vermelho</span>{" "}
          até corrigires a matrícula ou escolheres <strong>OK</strong> na
          Confiança. E a <strong>MATRICULA</strong> fica a{" "}
          <span className="rounded bg-red-300 px-1 dark:text-black">vermelho</span>{" "}
          nos casos de <strong>«sem cobertura GPS»</strong> — não há dados nossos
          para confirmar a rota, é preciso verificar à mão (Transpogest). Colunas
          técnicas ocultas <strong>ZZ / YY / XX / WW / VV</strong> guardam a
          sugestão, as horas originais e a matrícula planeada — não as apagues.
          Ordenar pelo filtro (por exemplo por ROTA) é seguro: o filtro abrange
          também estas colunas, que acompanham as linhas. Para o email, usa{" "}
          <strong>Exportar para envio</strong> em vez de apagar colunas à mão.
        </p>

        <h2 className="mt-5 mb-2 font-medium text-black/80 dark:text-white/80">
          Colunas esperadas
        </h2>
        <p className="text-black/50 dark:text-white/50">
          {EXPECTED_COLUMNS.join(" · ")}
        </p>
      </section>
    </main>
  );
}
