// Retired v1 endpoint: now a shim over POST /api/runs. A single `file` is a one-candidate run.
export const runtime = "nodejs";
export { POST } from "@/app/api/runs/route";
