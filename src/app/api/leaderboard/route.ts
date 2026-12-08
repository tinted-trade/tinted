import { answer, limit } from "@/server/guard";
import { currentWeek, paidWeeks } from "@/server/leaderboard";

export const dynamic = "force-dynamic";

/** This week's standings (refreshed at most every five minutes) and the weeks already paid. */
export const GET = (req: Request) =>
  answer(async () => {
    limit(req, "leaderboard", 60);
    const [current, paid] = await Promise.all([currentWeek(), paidWeeks()]);
    return { current, ...paid };
  });
