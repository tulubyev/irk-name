/** Машиночитаемые даты только для проверенных карточек без приблизительных дат. */
export function personDates(data: { status: string; datesApproximate: boolean; birthYear?: number; deathYear?: number }) {
  if (data.status !== 'verified' || data.datesApproximate) return {};
  const year = (n: number | undefined) => Number.isInteger(n) && n! >= 1 && n! <= 9999 ? String(n).padStart(4, '0') : undefined;
  const birthDate = year(data.birthYear);
  const deathDate = year(data.deathYear);
  return { ...(birthDate ? { birthDate } : {}), ...(deathDate ? { deathDate } : {}) };
}
