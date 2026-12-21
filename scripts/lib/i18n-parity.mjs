const pluralSuffix = /_(zero|one|two|few|many|other)$/;

export function flattenCatalog(catalog, prefix = '') {
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
    throw new Error(`Invalid catalog object at ${prefix || '<root>'}`);
  }
  const entries = Object.entries(catalog).flatMap(([key, value]) => {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      return [[fullKey, value]];
    }
    return Object.entries(flattenCatalog(value, fullKey));
  });
  const seen = new Set();
  for (const [key] of entries) {
    if (seen.has(key)) {
      throw new Error(`Duplicate flattened catalog key: ${key}`);
    }
    seen.add(key);
  }
  return Object.fromEntries(entries);
}

export function placeholders(value) {
  return [
    ...new Set([...value.matchAll(/{{\s*(-?)\s*([^{}]+?)\s*}}/g)].map((match) => `${match[1]}${match[2].trim()}`)),
  ].sort();
}

function pluralRoots(english) {
  return new Set(
    Object.keys(english)
      .filter((key) => key.endsWith('_other'))
      .map((key) => key.slice(0, -6))
  );
}

export function localeKeys(english, locale) {
  const roots = pluralRoots(english);
  const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
  const required = new Set();
  const allowed = new Set(Object.keys(english));
  for (const key of Object.keys(english)) {
    const root = key.replace(pluralSuffix, '');
    if (!roots.has(root) || root === key) {
      required.add(key);
    }
  }
  for (const root of roots) {
    for (const category of categories) {
      required.add(`${root}_${category}`);
      allowed.add(`${root}_${category}`);
    }
    // i18next permits an explicit zero override in every locale.
    allowed.add(`${root}_zero`);
  }
  return { required, allowed };
}

export function englishValue(english, key) {
  return english[key] ?? english[key.replace(pluralSuffix, '_other')];
}

export function inspectCatalogs(catalogs) {
  const english = catalogs['en-US'];
  if (!english) {
    throw new Error('The en-US catalog is missing.');
  }
  const violations = new Map();
  const empty = new Map();
  for (const [locale, catalog] of Object.entries(catalogs)) {
    if (locale === 'en-US') {
      continue;
    }
    const { required, allowed } = localeKeys(english, locale);
    const found = new Set();
    for (const key of required) {
      if (!Object.hasOwn(catalog, key)) {
        found.add(`missing-key:${key}`);
      }
    }
    for (const [key, value] of Object.entries(catalog)) {
      if (!allowed.has(key)) {
        found.add(`obsolete-key:${key}`);
      } else if (value.trim()) {
        const expected = placeholders(englishValue(english, key));
        const actual = placeholders(value);
        if (JSON.stringify(expected) !== JSON.stringify(actual)) {
          found.add(`placeholder-mismatch:${key}:${JSON.stringify([expected, actual])}`);
        }
      }
    }
    violations.set(locale, found);
    empty.set(
      locale,
      Object.keys(catalog)
        .filter((key) => allowed.has(key) && !catalog[key].trim())
        .sort()
    );
  }
  return { violations, empty };
}
