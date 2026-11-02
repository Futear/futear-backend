export function weightedShuffle(items, getWeight = (item) => item.probability) {
  return [...items]
    .map((item) => {
      const weight = Math.max(Number(getWeight(item)) || 0, 0.000001);
      const random = Math.max(Math.random(), 0.000001);

      return {
        item,
        score: -Math.log(random) / weight,
      };
    })
    .sort((a, b) => a.score - b.score)
    .map(({ item }) => item);
}

export function shuffle(items) {
  const result = [...items];

  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }

  return result;
}

export function hasActionImage(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function toNumberOrZero(value) {
  if (value === null || value === undefined || value === "") {
    return 0;
  }

  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export function getCountryName(country) {
  return String(country?.name || "")
    .trim()
    .toLowerCase();
}

export function getConmebolClubMinProbability(country) {
  const name = getCountryName(country);

  if (name === "argentina") return 0.8;
  if (name === "brasil" || name === "brazil") return 0.5;

  return 0.5;
}
