// Brands are the `campaign` key on senders and sequences. There is no
// brands table. Display names for the keys that already exist live here
// so the switcher can stay a list derived from live rows. A campaign key
// that is not listed still appears; its label is generated from the key.

export type BrandOption = {
  id: string;
  label: string;
};

const BRAND_LABELS: Record<string, string> = {
  aesthetic: "Aesthetic Device Pro",
  fusionauth: "FusionAuth",
  hvac: "Automate305",
};

const BRAND_CODES: Record<string, string> = {
  aesthetic: "ADP",
  fusionauth: "FA",
  hvac: "A305",
};

export function brandLabel(campaign: string): string {
  if (BRAND_LABELS[campaign]) return BRAND_LABELS[campaign];
  return campaign
    .replaceAll("_", " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

export function brandCode(campaign: string): string {
  if (BRAND_CODES[campaign]) return BRAND_CODES[campaign];
  const words = brandLabel(campaign).split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return words.map((word) => word[0]).join("").slice(0, 4).toUpperCase();
  }
  return (words[0] || campaign).slice(0, 3).toUpperCase();
}

// Unique brands from sender, sequence, and pipeline campaign values.
// "all" is the switcher's own choice, not a brand. "general" is the
// column default, not a brand anyone sends as.
export function brandsFromCampaigns(campaigns: Iterable<string | null | undefined>): BrandOption[] {
  const ids = new Set<string>();
  for (const campaign of campaigns) {
    const id = String(campaign || "").trim();
    if (!id || id === "all" || id === "general") continue;
    ids.add(id);
  }

  return [...ids]
    .map((id) => ({ id, label: brandLabel(id) }))
    .sort((left, right) => left.label.localeCompare(right.label, "en"));
}
