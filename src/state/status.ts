import { Osc7501Reporter } from "../rex/osc7501.ts";
import type { AppState, AppStore } from "./store.ts";

export function bindOsc7501Status(
  store: AppStore,
  writeFn: (seq: string) => void = (seq) => process.stdout.write(seq),
): () => void {
  const reporter = new Osc7501Reporter(writeFn, "numen");

  const sync = (state: AppState): void => {
    if (state.status === "connecting") {
      reporter.report({
        state: "working",
        msg: state.statusMessage || "Initializing agent",
      });
      return;
    }
    if (state.status === "idle") {
      reporter.report({ state: "idle" });
      return;
    }
    if (state.status === "working") {
      reporter.report({
        state: "working",
        msg: state.statusMessage || "Working...",
      });
      return;
    }
    if (state.status === "blocked") {
      reporter.report({
        state: "blocked",
        kind: state.blockedKind,
        msg:
          state.statusMessage ||
          (state.blockedKind === "auth"
            ? "Authentication required"
            : "Permission requested"),
      });
      return;
    }
    if (state.status === "done") {
      reporter.report({ state: "done", msg: state.statusMessage || "Done" });
      return;
    }
    reporter.report({ state: "error", msg: state.statusMessage || "Error" });
  };

  sync(store.state);
  return store.subscribe(sync);
}
