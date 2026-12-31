import { simulate } from "./simulation";

self.onmessage = ({ data }) => {
  try {
    self.postMessage(
      simulate(data.pnl, data.paths, data.seed, data.gross, data.method),
    );
  } catch {
    self.postMessage(null);
  }
};
