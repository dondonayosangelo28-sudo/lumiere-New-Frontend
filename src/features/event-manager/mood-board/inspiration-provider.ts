/**
 * Provider-agnostic inspiration search model for the mood board's
 * "Beyond the Library" panel.
 *
 * A future backend endpoint (e.g. Pexels or another media provider) can return
 * the same `InspirationSearchResponse` shape without exposing provider API keys
 * in the browser.
 */

export type InspirationProviderId = "sample" | "pexels" | string

export interface InspirationResultItem {
  id: string
  title: string
  imageUrl: string
  sourceLabel: string
  provider: InspirationProviderId
  attributionUrl?: string
  width?: number
  height?: number
  tags?: readonly string[]
}

export interface InspirationSearchResponse {
  query: string
  provider: InspirationProviderId
  isSampleData: boolean
  items: InspirationResultItem[]
}

export interface InspirationSearchProvider {
  search(query: string): Promise<InspirationSearchResponse>
}

export const SAMPLE_INSPIRATION_ITEMS: readonly InspirationResultItem[] = [
  {
    id: "sample-garden-twilight",
    title: "Candlelit garden tables",
    imageUrl: "/event-manager-images/garden.jpg",
    sourceLabel: "Sample inspiration",
    provider: "sample",
    width: 220,
    height: 165,
    tags: ["garden", "candlelit", "outdoor", "wedding", "florals", "twilight"],
  },
  {
    id: "sample-midnight-backdrop",
    title: "Midnight celebration glow",
    imageUrl: "/event-manager-images/newyear.jpg",
    sourceLabel: "Sample inspiration",
    provider: "sample",
    width: 220,
    height: 165,
    tags: ["midnight", "new year", "gold", "stage", "lights", "party"],
  },
  {
    id: "sample-festive-lounge",
    title: "Warm festive centerpiece",
    imageUrl: "/event-manager-images/christmas.jpg",
    sourceLabel: "Sample inspiration",
    provider: "sample",
    width: 220,
    height: 165,
    tags: ["christmas", "festive", "warm", "candles", "table", "red"],
  },
  {
    id: "sample-birthday-pastel",
    title: "Playful confetti palette",
    imageUrl: "/event-manager-images/birthday.jpg",
    sourceLabel: "Sample inspiration",
    provider: "sample",
    width: 220,
    height: 165,
    tags: ["birthday", "pastel", "confetti", "playful", "party", "color"],
  },
  {
    id: "sample-corporate-stage",
    title: "Modern gala lighting",
    imageUrl: "/event-manager-images/corporate.jpg",
    sourceLabel: "Sample inspiration",
    provider: "sample",
    width: 220,
    height: 165,
    tags: ["corporate", "gala", "stage", "modern", "lighting", "minimal"],
  },
  {
    id: "sample-editorial-flatlay",
    title: "Styled planning flatlay",
    imageUrl: "/event-manager-images/planning.jpg",
    sourceLabel: "Sample inspiration",
    provider: "sample",
    width: 220,
    height: 165,
    tags: ["planning", "flatlay", "linen", "editorial", "mood", "neutral"],
  },
]

export function searchInspirationResults(
  query: string,
  catalog: readonly InspirationResultItem[] = SAMPLE_INSPIRATION_ITEMS,
): InspirationSearchResponse {
  const trimmed = query.trim().toLowerCase()
  const items = !trimmed
    ? [...catalog]
    : catalog.filter((item) => {
        const haystack = [
          item.title,
          item.sourceLabel,
          ...(item.tags ?? []),
        ]
          .join(" ")
          .toLowerCase()
        return haystack.includes(trimmed)
      })
  return {
    query: query.trim(),
    provider: "sample",
    isSampleData: true,
    items,
  }
}
