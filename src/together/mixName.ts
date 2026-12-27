/** What a remote mix is called once it is kept. */
export function mixName(people: readonly string[]): string {
  if (!people.length) return 'Remote mix';
  return `Remote mix with ${people.length < 3 ? people.join(' and ') : `${people[0]} and ${people.length - 1} others`}`;
}
