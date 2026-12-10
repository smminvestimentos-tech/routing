import { NextRequest, NextResponse } from "next/server";
import {
  buildCleanWorkbook,
  cleanFilename,
  CleanSheetError,
} from "@/lib/sheet-match/xlsx-clean";

// «Exportar para envio»: takes the REVIEWED Azambuja sheet (our output after the
// admin's manual corrections) and returns the clean file for the email — no
// Confiança / Real / Dia Serviço / Armazém, no hidden technical columns, no
// conditional formatting, sorted by ROTA. Pure file transform: no database,
// nothing persisted. Internal tool, no auth — same stance as /api/azambuja-sheet.
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Envio inválido (esperado multipart/form-data)." },
      { status: 400 },
    );
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json(
      { error: "Nenhum ficheiro .xlsx enviado." },
      { status: 400 },
    );
  }

  try {
    const { fileBase64, sheetName, summary } = await buildCleanWorkbook(
      Buffer.from(await file.arrayBuffer()),
    );
    return NextResponse.json({
      filename: cleanFilename(sheetName, file.name),
      fileBase64,
      summary,
    });
  } catch (e) {
    if (e instanceof CleanSheetError) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    console.error("[azambuja-sheet/clean]", e);
    return NextResponse.json(
      { error: "Erro ao gerar o ficheiro para envio." },
      { status: 500 },
    );
  }
}
