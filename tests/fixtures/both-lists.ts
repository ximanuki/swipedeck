// SWIPEDECK asks Orca for a bot's needs-you and in-progress items in one list (#568). A stand-in that
// answers one status at a time is asked for each, and the two answers are joined as Orca joins them.
import type { Runner } from "../../src/server/orca-adapter";

export function bothLists(runner: Runner): Runner {
  return async (args) => {
    const at = args.indexOf("--status") + 1;
    if (at === 0 || args[at] !== "needs-you,in-progress") return runner(args);
    const ask = async (status: string) => {
      const res = await runner(args.map((a, i) => (i === at ? status : a)));
      return { res, result: JSON.parse(res.stdout || "{}").result as { items?: object[]; counts?: object } | undefined };
    };
    const open = await ask("needs-you");
    const active = await ask("in-progress");
    if (open.res.code !== 0) return open.res;
    const items = [...(open.result?.items ?? []), ...(active.result?.items ?? []).map((it) => ({ ...it, status: "in-progress" }))];
    return { ...open.res, stdout: JSON.stringify({ ok: true, result: { ...open.result, items } }) };
  };
}
