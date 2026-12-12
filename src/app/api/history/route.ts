export const dynamic = "force-dynamic";
import { getActivitySummary } from "@/lib/db";
export const runtime = "nodejs";
export async function GET() { return Response.json(getActivitySummary(), { headers: { "Cache-Control": "no-store" } }); }
