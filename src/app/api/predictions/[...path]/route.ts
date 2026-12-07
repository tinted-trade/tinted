import { answer, limit } from "@/server/guard";
import { relayJupiter } from "@/server/predictions/jupiter";
import { searchEvents, warmIndex } from "@/server/predictions/search";

export const dynamic = "force-dynamic";
/**
 * Jupiter refuses prediction buys from US, South Korean and Australian IPs, and it sees this server's IP. On Vercel
 * this pins the function to European regions; elsewhere, host the app outside those countries.
 */
export const preferredRegion = ["arn1", "fra1", "cdg1"];

type Context = { params: Promise<{ path: string[] }> };

const relay = (method: "GET" | "POST" | "DELETE") => (req: Request, { params }: Context) =>
  answer(async () => {
    limit(req, method === "GET" ? "predictions-read" : "predictions-write", method === "GET" ? 300 : 40);
    const path = (await params).path;
    if (method === "GET") warmIndex();
    if (method === "GET" && path.join("/") === "events/search") {
      const q = new URL(req.url).searchParams;
      return searchEvents(q.get("query") ?? "", Number(q.get("limit") ?? 40));
    }
    return relayJupiter(method, path, req);
  });

export const GET = relay("GET");
export const POST = relay("POST");
export const DELETE = relay("DELETE");
