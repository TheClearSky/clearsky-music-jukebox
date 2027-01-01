/**
 * What the networks say about every bar, in this order: 5 broad names (edge, instrumental, lead-up, chorus, verse), a new
 * section starts here, the catchy part starts / ends here, the hook starts here, (a drop), then 12 finer names.
 */
export const OUTS = 22, LINE = 5, CATCHY = 6, CATCHY_END = 7, HOOK = 8, FINE = 10;
export const FINE_NAMES = ['intro', 'verse', 'prechorus', 'chorus', 'postchorus', 'bridge', 'instrumental', 'build', 'drop', 'breakdown', 'outro', 'talk'] as const;
