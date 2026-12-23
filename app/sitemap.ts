import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: "https://tv.creativeplatform.xyz/", changeFrequency: "daily", priority: 1 },
    { url: "https://tv.creativeplatform.xyz/discover", changeFrequency: "daily", priority: 0.9 },
    { url: "https://tv.creativeplatform.xyz/leaderboard", changeFrequency: "daily", priority: 0.7 },
    { url: "https://tv.creativeplatform.xyz/predict", changeFrequency: "daily", priority: 0.7 },
    { url: "https://tv.creativeplatform.xyz/memberships", changeFrequency: "weekly", priority: 0.6 },
  ];
}
