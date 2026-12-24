/**
 * Deriv / Binary.com synthetic indices catalog (data layer only).
 *
 * `display` is what the app shows everywhere; `deriv` is the literal Deriv
 * symbol ID used in `ticks_history` requests. Synthetic indices have no real
 * transaction volume, so the engine receives volume 0 (or tick-derived).
 */

export interface DerivAsset {
  /** Display symbol used across the app. */
  display: string;
  /** Literal Deriv symbol ID. */
  deriv: string;
  name: string;
}

export const DERIV_CATALOG: DerivAsset[] = [
  // ---------------- Volatility Indices ----------------
  { display: "R_10", deriv: "R_10", name: "Volatility 10 Index" },
  { display: "R_25", deriv: "R_25", name: "Volatility 25 Index" },
  { display: "R_50", deriv: "R_50", name: "Volatility 50 Index" },
  { display: "R_75", deriv: "R_75", name: "Volatility 75 Index" },
  { display: "R_100", deriv: "R_100", name: "Volatility 100 Index" },
  { display: "1HZ10V", deriv: "1HZ10V", name: "Volatility 10 (1s) Index" },
  { display: "1HZ25V", deriv: "1HZ25V", name: "Volatility 25 (1s) Index" },
  { display: "1HZ50V", deriv: "1HZ50V", name: "Volatility 50 (1s) Index" },
  { display: "1HZ75V", deriv: "1HZ75V", name: "Volatility 75 (1s) Index" },
  { display: "1HZ100V", deriv: "1HZ100V", name: "Volatility 100 (1s) Index" },

  // ---------------- Crash / Boom ----------------
  { display: "BOOM500", deriv: "BOOM500", name: "Boom 500 Index" },
  { display: "BOOM1000", deriv: "BOOM1000", name: "Boom 1000 Index" },
  { display: "CRASH500", deriv: "CRASH500", name: "Crash 500 Index" },
  { display: "CRASH1000", deriv: "CRASH1000", name: "Crash 1000 Index" },

  // ---------------- Jump Indices ----------------
  { display: "JUMP10", deriv: "JD10", name: "Jump 10 Index" },
  { display: "JUMP25", deriv: "JD25", name: "Jump 25 Index" },
  { display: "JUMP50", deriv: "JD50", name: "Jump 50 Index" },
  { display: "JUMP75", deriv: "JD75", name: "Jump 75 Index" },
  { display: "JUMP100", deriv: "JD100", name: "Jump 100 Index" },
];

/** Resolve a display symbol to its literal Deriv symbol ID. */
export function derivSymbolId(display: string): string | null {
  const hit = DERIV_CATALOG.find((a) => a.display === display || a.deriv === display);
  return hit?.deriv ?? null;
}

/** Deriv granularity (seconds) per engine timeframe. */
export const DERIV_GRANULARITY: Record<string, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  M30: 1800,
  "1H": 3600,
  "4H": 14400,
  "1D": 86400,
};

// New Deriv API public WebSocket: market-data access requires no App ID query parameter or authentication.
export const DERIV_WS_URL = "wss://api.derivws.com/trading/v1/options/ws/public";
