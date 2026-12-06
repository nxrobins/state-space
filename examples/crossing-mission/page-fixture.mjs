/** A document with just enough behaviour to run the mission page's wiring under Node. The CPU
 * checks press its buttons and read its text; it lays out and draws nothing. */

function createElement(tag, attributes = '') {
  const listeners = new Map();
  const has = (name) => new RegExp(`(?:^|\\s)${name}(?:\\s|=|$)`).test(attributes);
  const node = {
    tagName: tag.toUpperCase(),
    className: /\bclass="([^"]*)"/.exec(attributes)?.[1] ?? '',
    textContent: '',
    hidden: has('hidden'),
    disabled: has('disabled'),
    checked: has('checked'),
    type: /\btype="([^"]*)"/.exec(attributes)?.[1] ?? '',
    value: /\bvalue="([^"]*)"/.exec(attributes)?.[1] ?? '',
    max: Number(/\bmax="([^"]*)"/.exec(attributes)?.[1] ?? 0),
    files: null,
    dataset: {},
    style: {},
    attributes: {},
    children: [],
    append(...nodes) {
      node.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      node.children = nodes;
    },
    setAttribute(name, value) {
      node.attributes[name] = String(value);
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    setPointerCapture() {},
    /** Deliver one event to this element's listeners, as the browser does for a user action. */
    dispatch(type, event = {}) {
      for (const listener of listeners.get(type) ?? [])
        listener({ type, target: node, preventDefault() {}, ...event });
    },
    /** A disabled control ignores a click, as it does in a browser. */
    click() {
      if (!node.disabled) node.dispatch('click');
    },
  };
  return node;
}

/** The elements of `html` that carry an id, with their initial state, and a way to make more. */
export function createFakeDocument(html) {
  const byId = new Map();
  for (const [, tag, attributes] of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/g)) {
    const id = /\bid="([^"]+)"/.exec(attributes)?.[1];
    if (id) byId.set(id, createElement(tag, attributes));
  }
  return {
    getElementById: (id) => byId.get(id) ?? null,
    createElement: (tag) => createElement(tag),
  };
}

/** An element's own text followed by its descendants', in document order. */
export function textOf(node) {
  return [node.textContent, ...node.children.map(textOf)].filter(Boolean).join(' ');
}

/** Every descendant, depth first. */
export function descendants(node) {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}
