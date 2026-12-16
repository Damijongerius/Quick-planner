import { getProjectAccess } from "@/lib/actions/helpers";
import { buildOwnExport } from "@/lib/actions/exportCore";
import { exportToCsv, exportToJson } from "@/lib/importer/export";
import { appBaseUrl } from "@/lib/mail/config";
import { exportToObsidianZip } from "@/lib/obsidian/vaultExport";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Download a project as JSON (everything, re-importable), CSV (spreadsheet), or Obsidian Vault (.zip). Any member may export. */
export async function GET(req: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const access = await getProjectAccess(projectId);
  if (!access) return new Response("Not found", { status: 404 });

  const data = await buildOwnExport(projectId);
  if (!data) return new Response("Not found", { status: 404 });

  const requested = new URL(req.url).searchParams.get("format");
  const base = (data.project?.name ?? "project").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project";
  const stamp = new Date().toISOString().slice(0, 10);

  if (requested === "obsidian") {
    const zipBytes = exportToObsidianZip(data, appBaseUrl(), projectId);
    return new Response(Buffer.from(zipBytes), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${base}-${stamp}-obsidian.zip"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const format = requested === "csv" ? "csv" : "json";
  const body = format === "csv" ? exportToCsv(data) : exportToJson(data);
  return new Response(body, {
    headers: {
      "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${base}-${stamp}.${format}"`,
      "Cache-Control": "no-store",
    },
  });
}
