import { waitUntil } from "@vercel/functions";
import { NextResponse } from "next/server";
import { getBoss } from "@/lib/queue/boss";
import { drainQueue, shouldStartDrain } from "@/lib/queue/drain";

export const runtime = "nodejs";
/** The most a Hobby function may run; a drain stops taking new files well before this. */
export const maxDuration = 300;

/**
 * Starts screening the queued files in the background of this function and answers right away.
 * The progress banner calls it every few seconds while a run is open: it does nothing (cheap) when
 * nothing is waiting or enough files are already being screened. Needs a signed-in session (the
 * middleware), so it cannot be used to burn model credits anonymously.
 */
export async function POST() {
  try {
    const boss = await getBoss();
    if (!(await shouldStartDrain(boss))) return NextResponse.json({ started: false });

    waitUntil(
      drainQueue(boss)
        .then((result) => console.log("[drain] finished", JSON.stringify(result)))
        .catch((err) => console.error("[drain] crashed", err)),
    );
    return NextResponse.json({ started: true }, { status: 202 });
  } catch (err) {
    console.error("[queue][drain]", err);
    return NextResponse.json({ error: "Could not start screening." }, { status: 500 });
  }
}
