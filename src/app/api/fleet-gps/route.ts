import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  normalizeGpsNumber,
  normalizeGpsPlate,
  parseGpsWorkbook,
} from "@/lib/fleet/gps-numbers";

// «Nº móvel (GPS) → matrícula» (fleet_gps_numbers, 0047). Internal tool, no
// auth yet — same stance as /api/fleet-trucks.
//
//   POST multipart  file=<xlsx>          importa (Plano Mestre ou tabela simples)
//   POST json       {gps_number, plate}  cria/altera uma linha à mão
//   DELETE json     {gps_number}         apaga uma linha
export const dynamic = "force-dynamic";

const TABLE = "fleet_gps_numbers";

export async function POST(request: NextRequest) {
  const supabase = createAdminClient();
  const type = request.headers.get("content-type") ?? "";

  if (type.includes("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json({ error: "Escolhe um ficheiro .xlsx." }, { status: 400 });
    }
    let wb: XLSX.WorkBook;
    try {
      wb = XLSX.read(Buffer.from(await file.arrayBuffer()), { type: "buffer" });
    } catch {
      return NextResponse.json({ error: "Não consegui abrir o ficheiro como Excel." }, { status: 400 });
    }
    const parsed = parseGpsWorkbook(wb);
    if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 422 });

    const now = new Date().toISOString();
    const { error } = await supabase.from(TABLE).upsert(
      parsed.entries.map((e) => ({ ...e, source: "importado", updated_at: now })),
      { onConflict: "gps_number" },
    );
    if (error) {
      return NextResponse.json({ error: `Falha ao gravar: ${error.message}` }, { status: 500 });
    }
    return NextResponse.json({
      imported: parsed.entries.length,
      conflicts: parsed.conflicts,
      sheets: parsed.sheets,
    });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }
  const gps_number = normalizeGpsNumber(body.gps_number);
  const plate = normalizeGpsPlate(body.plate);
  if (!gps_number) {
    return NextResponse.json({ error: "Nº móvel inválido (3 a 6 algarismos)." }, { status: 422 });
  }
  if (!plate) {
    return NextResponse.json({ error: "Matrícula inválida (ex.: 41-XR-50)." }, { status: 422 });
  }
  const { data, error } = await supabase
    .from(TABLE)
    .upsert(
      { gps_number, plate, source: "manual", updated_at: new Date().toISOString() },
      { onConflict: "gps_number" },
    )
    .select("gps_number, plate, source, updated_at")
    .single();
  if (error) {
    return NextResponse.json({ error: `Falha ao gravar: ${error.message}` }, { status: 500 });
  }
  return NextResponse.json({ row: data });
}

export async function DELETE(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }
  const gps_number = normalizeGpsNumber(body.gps_number);
  if (!gps_number) return NextResponse.json({ error: "Nº móvel inválido." }, { status: 422 });
  const supabase = createAdminClient();
  const { error } = await supabase.from(TABLE).delete().eq("gps_number", gps_number);
  if (error) {
    return NextResponse.json({ error: `Falha ao apagar: ${error.message}` }, { status: 500 });
  }
  return NextResponse.json({ deleted: gps_number });
}
