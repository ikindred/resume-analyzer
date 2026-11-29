// Retired v1 endpoint: now a shim over POST /api/runs (same form, 202 { runId, ... }).
export const runtime = "nodejs";
export { POST } from "@/app/api/runs/route";
