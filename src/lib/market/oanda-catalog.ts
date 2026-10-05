/** OANDA v20 instrument catalog (browser-safe). display -> OANDA instrument name. */
import type { MarketAssetType } from "./symbol-types";

export interface OandaAsset {
  display: string;
  instrument: string;
  type: MarketAssetType;
  name: string;
}

const FX = [
  "AUD/CAD","AUD/CHF","AUD/HKD","AUD/JPY","AUD/NZD","AUD/SGD","AUD/USD","CAD/CHF","CAD/HKD","CAD/JPY","CAD/SGD",
  "CHF/HKD","CHF/JPY","CHF/ZAR","EUR/AUD","EUR/CAD","EUR/CHF","EUR/CZK","EUR/DKK","EUR/GBP","EUR/HKD","EUR/HUF",
  "EUR/JPY","EUR/NOK","EUR/NZD","EUR/PLN","EUR/SEK","EUR/SGD","EUR/TRY","EUR/USD","EUR/ZAR","GBP/AUD","GBP/CAD",
  "GBP/CHF","GBP/HKD","GBP/JPY","GBP/NZD","GBP/PLN","GBP/SGD","GBP/USD","GBP/ZAR","HKD/JPY","NZD/CAD","NZD/CHF",
  "NZD/HKD","NZD/JPY","NZD/SGD","NZD/USD","SGD/CHF","SGD/JPY","TRY/JPY","USD/CAD","USD/CHF","USD/CNH","USD/CZK",
  "USD/DKK","USD/HKD","USD/HUF","USD/JPY","USD/MXN","USD/NOK","USD/PLN","USD/SEK","USD/SGD","USD/THB","USD/ZAR","USD/TRY",
];

const INDICES: [string, string][] = [
  ["AU200_AUD","Australia 200"],["CN50_USD","China A50"],["CHINAH_HKD","China H Shares"],["EU50_EUR","Europe 50"],
  ["FR40_EUR","France 40"],["DE30_EUR","Germany 30"],["HK33_HKD","Hong Kong 33"],["JP225_USD","Japan 225"],
  ["JP225Y_JPY","Japan 225 (JPY)"],["NL25_EUR","Netherlands 25"],["SG30_SGD","Singapore 30"],["ESPIX_EUR","Spain 35"],
  ["CH20_CHF","Switzerland 20"],["UK100_GBP","UK 100"],["NAS100_USD","US Nas 100"],["US2000_USD","US Russ 2000"],
  ["SPX500_USD","US SPX 500"],["US30_USD","US Wall St 30"],
];

const COMMODITIES: [string, string][] = [
  ["BCO_USD","Brent Crude Oil"],["WTICO_USD","West Texas Oil"],["XCU_USD","Copper"],["CORN_USD","Corn"],
  ["WHEAT_USD","Wheat"],["SOYBN_USD","Soybeans"],["SUGAR_USD","Sugar"],["NATGAS_USD","Natural Gas"],
  ["XAU_USD","Gold"],["XAU_AUD","Gold/AUD"],["XAU_CAD","Gold/CAD"],["XAU_CHF","Gold/CHF"],["XAU_EUR","Gold/EUR"],
  ["XAU_GBP","Gold/GBP"],["XAU_HKD","Gold/HKD"],["XAU_JPY","Gold/JPY"],["XAU_NZD","Gold/NZD"],["XAU_SGD","Gold/SGD"],
  ["XAG_USD","Silver"],["XAG_AUD","Silver/AUD"],["XAG_CAD","Silver/CAD"],["XAG_CHF","Silver/CHF"],["XAG_EUR","Silver/EUR"],
  ["XAG_GBP","Silver/GBP"],["XAG_HKD","Silver/HKD"],["XAG_JPY","Silver/JPY"],["XAG_NZD","Silver/NZD"],["XAG_SGD","Silver/SGD"],
  ["XPT_USD","Platinum"],["XPD_USD","Palladium"],
];

const BONDS: [string, string][] = [
  ["DE10YB_EUR","Bund"],["UK10YB_GBP","UK 10Y Gilt"],["USB10Y_USD","US 10Y T-Note"],
  ["USB02Y_USD","US 2Y T-Note"],["USB05Y_USD","US 5Y T-Note"],["USB30Y_USD","US T-Bond"],
];

const toDisplay = (inst: string) => inst.replace("_", "/");

export const OANDA_CATALOG: OandaAsset[] = [
  ...FX.map((d) => ({ display: d, instrument: d.replace("/", "_"), type: "forex" as const, name: `${d} (OANDA)` })),
  ...INDICES.map(([i, n]) => ({ display: toDisplay(i), instrument: i, type: "index" as const, name: `${n} (OANDA)` })),
  ...COMMODITIES.map(([i, n]) => ({ display: toDisplay(i), instrument: i, type: "commodity" as const, name: `${n} (OANDA)` })),
  // Bonds have no dedicated tab; they are listed under indices.
  ...BONDS.map(([i, n]) => ({ display: toDisplay(i), instrument: i, type: "index" as const, name: `${n} bond (OANDA)` })),
];

const BY_DISPLAY = new Map(OANDA_CATALOG.map((a) => [a.display.toUpperCase(), a]));
export function findOandaAsset(display: string): OandaAsset | undefined {
  return BY_DISPLAY.get(display.toUpperCase());
}
