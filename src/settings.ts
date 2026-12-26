import { Context, Layer } from "effect";
import type { Provider } from "./types.js";
export type SettingsShape = Partial<Record<`${Provider}ApiKey`, string | undefined>>;
export class Settings extends Context.Service<Settings, SettingsShape>()(
  "web-search/Settings",
) {}
export function settingsFromEnv(env: NodeJS.ProcessEnv = process.env): SettingsShape {
  return {
    braveApiKey: env.BRAVE_API_KEY?.trim(),
    exaApiKey: env.EXA_API_KEY?.trim(),
    firecrawlApiKey: env.FIRECRAWL_API_KEY?.trim(),
    keenableApiKey: env.KEENABLE_API_KEY?.trim(),
    parallelApiKey: env.PARALLEL_API_KEY?.trim(),
    tinyfishApiKey: env.TINYFISH_API_KEY?.trim(),
  };
}
export const SettingsLive = Layer.sync(Settings, () => settingsFromEnv());
export const settingsLayer = (settings: SettingsShape): Layer.Layer<Settings> =>
  Layer.succeed(Settings, settings);
