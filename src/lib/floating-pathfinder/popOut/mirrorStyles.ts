const STYLESHEET_SELECTOR = 'style, link[rel="stylesheet"]';

/**
 * Keeps `target` (the pop-out window's document) styled like this tab: copies every `<style>` and stylesheet
 * `<link>`, and the `<html>`/`<body>` attributes Grafana's theme hangs on, then follows changes. Returns the stop.
 *
 * Emotion, which Grafana and @grafana/ui share with Pathfinder, adds rules with `CSSStyleSheet.insertRule` in
 * production builds, which no MutationObserver sees, so `insertRule` and `deleteRule` are wrapped while a mirror
 * runs. A rule appended to the end of a sheet, as emotion appends, goes to the end of the copy at once; copying the
 * whole sheet again would also re-add Grafana's `@font-face` rules and flash fallback fonts. Any other change copies
 * the sheet whole, once per microtask.
 *
 * The copies belong to the other window's realm, so they are never checked with `instanceof` here.
 */
export function mirrorStyles(target: Document): () => void {
  const styles = new Map<Node, HTMLStyleElement>();
  const links = new Map<Node, HTMLLinkElement>();
  const dirty = new Set<HTMLStyleElement>();
  let stopped = false;

  const flush = () => {
    for (const source of dirty) {
      const copy = styles.get(source);
      if (!stopped && copy) {
        copyRules(source, copy);
      }
    }
    dirty.clear();
  };

  // A microtask, not an animation frame: the tab may be hidden while the window is in use, which pauses its frames.
  const markDirty = (source: HTMLStyleElement) => {
    if (dirty.size === 0) {
      queueMicrotask(flush);
    }
    dirty.add(source);
  };

  // Sheets of equal specificity cascade in document order, so a copy goes where its source is among the others.
  const place = (source: Element, copy: Element) => {
    const sources = Array.from(document.querySelectorAll(STYLESHEET_SELECTOR));
    for (const later of sources.slice(sources.indexOf(source) + 1)) {
      const laterCopy = styles.get(later) ?? links.get(later);
      if (laterCopy) {
        laterCopy.before(copy);
        return;
      }
    }
    target.head.append(copy);
  };

  /** Appends `rule` to the end of the copy of `source`; false when the copy cannot take it. */
  const appendRule = (source: HTMLStyleElement, rule: string) => {
    const sheet = styles.get(source)?.sheet;
    if (stopped || !sheet) {
      return false;
    }
    try {
      sheet.insertRule(rule, sheet.cssRules.length);
      return true;
    } catch {
      return false;
    }
  };

  const mirrorNode = (node: Node) => {
    if (node instanceof HTMLLinkElement && node.rel === 'stylesheet' && !links.has(node)) {
      const link = target.createElement('link');
      link.rel = 'stylesheet';
      link.href = node.href;
      place(node, link);
      links.set(node, link);
    } else if (node instanceof HTMLStyleElement && !styles.has(node)) {
      const style = target.createElement('style');
      place(node, style);
      copyRules(node, style);
      styles.set(node, style);
    }
  };

  const unmirrorNode = (node: Node) => {
    styles.get(node)?.remove();
    styles.delete(node);
    links.get(node)?.remove();
    links.delete(node);
  };

  const syncAttributes = () => {
    copyAttributes(document.documentElement, target.documentElement);
    copyAttributes(document.body, target.body);
  };

  document.querySelectorAll(STYLESHEET_SELECTOR).forEach(mirrorNode);
  syncAttributes();

  const nodes = new MutationObserver((records) => {
    for (const record of records) {
      // Emotion in development edits a `<style>`'s text: a child of it changes, or its text node does.
      const owner = record.type === 'characterData' ? record.target.parentNode : record.target;
      if (owner instanceof HTMLStyleElement && styles.has(owner)) {
        markDirty(owner);
      }
      record.addedNodes.forEach(mirrorNode);
      record.removedNodes.forEach(unmirrorNode);
    }
  });
  nodes.observe(document.documentElement, { subtree: true, childList: true, characterData: true });

  const attributes = new MutationObserver(syncAttributes);
  attributes.observe(document.documentElement, { attributes: true });
  attributes.observe(document.body, { attributes: true });

  const proto = CSSStyleSheet.prototype;
  const { insertRule, deleteRule } = proto;
  const ownerOf = (sheet: CSSStyleSheet) => {
    const owner = sheet.ownerNode;
    return owner instanceof HTMLStyleElement && styles.has(owner) ? owner : undefined;
  };
  const wrappedInsert: typeof insertRule = function (this: CSSStyleSheet, rule, index) {
    const inserted = insertRule.call(this, rule, index);
    const owner = ownerOf(this);
    // A whole copy already pending carries this rule too.
    if (owner && (inserted !== this.cssRules.length - 1 || dirty.has(owner) || !appendRule(owner, rule))) {
      markDirty(owner);
    }
    return inserted;
  };
  const wrappedDelete: typeof deleteRule = function (this: CSSStyleSheet, index) {
    deleteRule.call(this, index);
    const owner = ownerOf(this);
    if (owner) {
      markDirty(owner);
    }
  };
  proto.insertRule = wrappedInsert;
  proto.deleteRule = wrappedDelete;

  return () => {
    stopped = true;
    nodes.disconnect();
    attributes.disconnect();
    // Only undoes this mirror's wrappers; anything that wrapped them since keeps its own.
    if (proto.insertRule === wrappedInsert) {
      proto.insertRule = insertRule;
    }
    if (proto.deleteRule === wrappedDelete) {
      proto.deleteRule = deleteRule;
    }
    styles.clear();
    links.clear();
    dirty.clear();
  };
}

/** Copies a `<style>`'s rules rather than its text: rules added through the CSSOM are not in the text. */
function copyRules(source: HTMLStyleElement, copy: HTMLStyleElement) {
  const rules = source.sheet?.cssRules;
  copy.textContent = rules ? Array.from(rules, (rule) => rule.cssText).join('\n') : (source.textContent ?? '');
}

function copyAttributes(source: Element, copy: Element) {
  for (const { name, value } of Array.from(source.attributes)) {
    copy.setAttribute(name, value);
  }
  for (const { name } of Array.from(copy.attributes)) {
    if (!source.hasAttribute(name)) {
      copy.removeAttribute(name);
    }
  }
}
