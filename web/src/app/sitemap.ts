import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["", "/help", "/privacy", "/terms"].map((p) => ({ url: `https://latafti.com${p}` }));
}
