// 输入框来自 LeiBox，渲染在 shadow root 内。验证脚本沿用旧的 light DOM 选择器，
// 这里在页面里把这些选择器转换为对 shadow 内对应元素的查询，不改变被测应用。
const source = `(() => {
  const HOST = '[data-motion-component="deep-agent-composer"]';
  const TOKEN = /\\.composer__textarea|\\.composer__send--image|\\.composer__send(?::not\\(:disabled\\))?|\\.composer-thumb:not\\(\\.is-busy\\):not\\(\\.is-error\\)|\\.composer-thumb__progress|\\.composer-attachments img|\\.composer input\\[type=file\\]|input\\[type="?file"?\\]/;
  const INNER = (token) => {
    if (token === ".composer__textarea") return "textarea";
    if (token.startsWith(".composer__send:not")) return ".composer-send-btn:not(:disabled)";
    if (token.startsWith(".composer__send")) return ".composer-send-btn";
    if (token.startsWith(".composer-thumb__progress")) return "[data-composer-thumb=processing]";
    if (token.startsWith(".composer-thumb")) return "[data-composer-thumb=ready]";
    if (token === ".composer-attachments img") return "[data-composer-thumb] img";
    return "input[type=file]";
  };
  const shadowOf = (host) => host.firstElementChild?.shadowRoot ?? null;
  const protos = [Document.prototype, Element.prototype];
  const originals = protos.map((proto) => ({ one: proto.querySelector, all: proto.querySelectorAll }));
  const hostsIn = (base) => (base.nodeType === 9 ? originals[0] : originals[1]).all.call(base, HOST);
  const resolve = (self, selector, all, index) => {
    const original = originals[index];
    if (typeof selector !== "string") return null;
    if (selector === "button") {
      const found = Array.from(original.all.call(self, selector));
      for (const host of hostsIn(self)) found.push(...(shadowOf(host)?.querySelectorAll("button") ?? []));
      return found;
    }
    const match = TOKEN.exec(selector);
    if (!match) return null;
    const scope = selector.slice(0, match.index).trim();
    const bases = scope ? Array.from(original.all.call(self, scope)) : [self];
    const results = [];
    for (const base of bases) {
      const hosts = base.matches?.(HOST) ? [base] : Array.from(hostsIn(base));
      for (const host of hosts) results.push(...(shadowOf(host)?.querySelectorAll(INNER(match[0])) ?? []));
    }
    return results.length ? results : null;
  };
  const nativeMatches = Element.prototype.matches;
  Element.prototype.matches = function (selector) {
    const match = typeof selector === "string" ? TOKEN.exec(selector) : null;
    if (!match) return nativeMatches.call(this, selector);
    const root = this.getRootNode();
    const surface = root instanceof ShadowRoot ? root.host : null;
    const host = surface?.parentElement;
    if (!host || !nativeMatches.call(host, HOST)) return false;
    const scope = selector.slice(0, match.index).trim();
    return nativeMatches.call(this, INNER(match[0])) && (!scope || Boolean(host.closest(scope)));
  };
  const activeDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, "activeElement");
  Object.defineProperty(Document.prototype, "activeElement", { get() {
    let active = activeDescriptor.get.call(this);
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  } });
  protos.forEach((proto, index) => {
    proto.querySelector = function (selector) {
      const found = resolve(this, selector, false, index);
      return found ? found[0] ?? null : originals[index].one.call(this, selector);
    };
    proto.querySelectorAll = function (selector) {
      const found = resolve(this, selector, true, index);
      return found ?? originals[index].all.call(this, selector);
    };
  });
})();`;

export function installComposerShim(send) {
  return send("Page.addScriptToEvaluateOnNewDocument", { source });
}
