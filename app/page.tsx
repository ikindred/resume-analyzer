import { redirect } from "next/navigation";

/** v2 has no home page of its own: the app starts at the jobs list. */
export default function Home() {
  redirect("/jobs");
}
