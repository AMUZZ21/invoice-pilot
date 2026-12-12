import { resetDemoData } from "@/lib/db";
import { workspaceOf } from "@/lib/ws";
export const runtime = "nodejs";
export async function POST(req: Request) {
 if (process.env.DEMO_MODE !== "true") return Response.json({ error: "Demo reset is disabled." }, { status: 403 });
 resetDemoData(workspaceOf(req));
 return Response.json({ ok: true, message: "Your demo workspace was reset." });
}
