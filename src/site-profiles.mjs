import linHaoming from "../sites/lin-haoming/site.config.mjs";
import cuowen from "../sites/cuowen/site.config.mjs";

export const DEFAULT_SITE_ID = "lin-haoming";
export const SITE_PROFILES = Object.freeze({
  [linHaoming.siteId]: Object.freeze(linHaoming),
  [cuowen.siteId]: Object.freeze(cuowen),
});

export const RECORD_MODES = Object.freeze(["simple", "extended"]);

export function getSiteProfile(siteId) {
  const id = String(siteId || "").trim().toLowerCase();
  const profile = SITE_PROFILES[id];
  if (!profile) {
    throw new Error(`未知站点 SITE_ID=${siteId}，只支持 ${Object.keys(SITE_PROFILES).join(" / ")}。`);
  }
  return profile;
}
