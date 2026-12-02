export function hasRussianProse(value: string) {
  const prose = value
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\b[0-9a-f]{40,64}\b/gi, " ")
    .replace(/`[^`]*`/g, " ");
  const letters = prose.match(/[A-Za-zА-Яа-яЁё]/g) ?? [];
  const russianLetters = prose.match(/[А-Яа-яЁё]/g) ?? [];
  return letters.length === 0 || (russianLetters.length >= 3 && russianLetters.length / letters.length >= 0.35);
}
