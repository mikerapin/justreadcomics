// A small robots.txt reader (RFC 9309): the group for our product token (or `*`), `*` and `$`
// wildcards, longest-match Allow/Disallow with Allow winning ties, and Crawl-delay.
export interface RobotsRules {
  allows(path: string): boolean;
  crawlDelayMs?: number;
}

const toPattern = (path: string) => {
  const anchored = path.endsWith('$');
  const body = (anchored ? path.slice(0, -1) : path)
    .split('*')
    .map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
};

/** `userAgent` is our full User-Agent; its product token ("JustReadComicsBot") picks the group. */
export const parseRobots = (text: string, userAgent: string): RobotsRules => {
  type Group = {
    agents: string[];
    rules: { allow: boolean; path: string; pattern: RegExp }[];
    delay?: number;
  };
  const groups: Group[] = [];
  let current: Group | undefined;
  let lastWasAgent = false;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const match = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!match) continue;
    const [, field, value] = match;
    const key = field.toLowerCase();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if ((key === 'disallow' || key === 'allow') && value) {
      current.rules.push({ allow: key === 'allow', path: value, pattern: toPattern(value) });
    }
    if (key === 'crawl-delay' && !Number.isNaN(Number(value))) current.delay = Number(value);
  }

  const token = (userAgent.split('/')[0] ?? userAgent).trim().toLowerCase();
  const group =
    groups.find(g => g.agents.includes(token)) ?? groups.find(g => g.agents.includes('*'));

  return {
    allows: path => {
      let best: { allow: boolean; path: string } | undefined;
      for (const rule of group?.rules ?? []) {
        if (!rule.pattern.test(path)) continue;
        if (
          !best ||
          rule.path.length > best.path.length ||
          (rule.path.length === best.path.length && rule.allow)
        )
          best = rule;
      }
      return best?.allow ?? true;
    },
    crawlDelayMs: group?.delay !== undefined ? group.delay * 1000 : undefined,
  };
};
