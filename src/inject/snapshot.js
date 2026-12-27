// Serialises the finished DOM, including what outerHTML leaves out.
(async () => {
  const { dirtySheets = new WeakSet(), films = new Map() } = window.__twinframe || {};
  const VOID = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
  const RAW = new Set(['style', 'script', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']);
  const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;');
  const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/\u00a0/g, '&nbsp;');
  const warnings = [];
  const stills = [];
  const reels = [];

  const rulesOf = (sheet) => { try { return [...sheet.cssRules].map((r) => r.cssText).join('\n'); } catch { return null; } };

  // Removing a script changes what :first-child, :nth-child() and "+" match. Where that matters an inert element stays in its place.
  const structural = [];
  const collect = (rules) => {
    for (const rule of rules) {
      if (rule.selectorText && /:(first|last|only|nth|nth-last)-child|:empty|[+~]/.test(rule.selectorText)) structural.push(rule.selectorText.replace(/::[\w-]+(\([^)]*\))?/g, ''));
      if (rule.cssRules) collect(rule.cssRules);
    }
  };
  for (const sheet of document.styleSheets) { try { collect(sheet.cssRules); } catch { /* cross-origin sheet */ } }
  const gone = (el) => el.localName === 'script' || el.localName === 'noscript';
  const matches = (el) => structural.map((s) => { try { return el.matches(s) ? 1 : 0; } catch { return 0; } }).join('');
  for (const parent of new Set([...document.querySelectorAll('body script, body noscript')].map((s) => s.parentElement))) {
    const scripts = [...parent.children].filter(gone);
    const others = [...parent.children].filter((c) => !gone(c));
    const before = others.map(matches).join('|');
    const marks = scripts.map((s) => { const mark = document.createComment(''); s.replaceWith(mark); return mark; });
    const changed = structural.length > 0 && others.map(matches).join('|') !== before;
    for (const mark of marks) {
      if (!changed) { mark.remove(); continue; }
      const holder = document.createElement('template');
      holder.setAttribute('data-placeholder', '');
      mark.replaceWith(holder);
    }
  }

  async function attributes(el) {
    const attrs = new Map([...el.attributes].map((a) => [a.name, a.value]));
    for (const name of [...attrs.keys()]) if (/^on/i.test(name) || name === 'nonce' || name === 'integrity') attrs.delete(name);
    if (el instanceof HTMLInputElement) {
      const secret = el.type === 'password' || /password|one-time-code|cc-/i.test(el.autocomplete);
      if (secret) attrs.delete('value');
      else if (/^(checkbox|radio)$/.test(el.type)) { if (el.checked) attrs.set('checked', ''); else attrs.delete('checked'); } else if (el.type !== 'file' && el.value !== (el.getAttribute('value') ?? '')) attrs.set('value', el.value);
    }
    if (el instanceof HTMLOptionElement) { if (el.selected && el.closest('select')) attrs.set('selected', ''); else attrs.delete('selected'); }
    if (el instanceof HTMLImageElement && el.src.startsWith('blob:')) {
      try {
        const blob = await (await fetch(el.src)).blob();
        attrs.set('src', await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); }));
      } catch { warnings.push('An image made in memory could not be saved.'); }
    }
    if (el instanceof HTMLCanvasElement && el.width && el.height) {
      try {
        stills.push(el.toDataURL('image/png'));
        const style = attrs.get('style') || '';
        attrs.set('style', `${style}${style && !/;\s*$/.test(style) ? ';' : ''}background-image:url("twin-still:${stills.length - 1}");background-size:100% 100%;background-origin:content-box;background-repeat:no-repeat;`);
        attrs.set('data-still', '');
        if (films.has(el)) attrs.set('data-film', String(reels.push(films.get(el)) - 1));
      } catch { warnings.push('A canvas holds cross-origin pixels and could not be saved as a still.'); }
    }
    return [...attrs].map(([k, v]) => ` ${k}="${escAttr(v)}"`).join('');
  }

  // JSX drops line breaks and spaces between elements. For each run of text this says what they are worth:
  // 0 nothing, 1 a space, 2 every character. A run ends at an element, because scripts and comments are left out.
  let spaces = '';
  function worth(run, node, before, after) {
    const host = node.nodeType === Node.ELEMENT_NODE ? node : node.host;
    if (!host.isConnected) return 1;
    const style = getComputedStyle(host);
    if (!/^(collapse|)$/.test(style.whiteSpaceCollapse ?? '')) return 2;
    if (run.some((t) => t.data.trim())) return 1;
    if (/flex|grid|^table(-row|-row-group)?$/.test(style.display)) return 0;
    const range = document.createRange();
    const inline = (el) => el && /^(inline|contents|ruby)/.test(getComputedStyle(el).display);
    return inline(before) || inline(after) || run.some((t) => { range.selectNode(t); return range.getClientRects().length > 0; }) ? 1 : 0;
  }
  async function children(node) {
    let out = '';
    let run = [];
    let before = null;
    const flush = (after) => { if (run.length && !RAW.has(node.localName)) spaces += worth(run, node, before, after); run = []; };
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE && child.data) run.push(child);
      else if (child.nodeType === Node.ELEMENT_NODE && !gone(child)) { flush(child); before = child; }
      out += await serialise(child, node);
    }
    flush(null);
    return out;
  }
  async function serialise(node, parent) {
    if (node.nodeType === Node.TEXT_NODE) return RAW.has(parent.localName) ? node.data : escText(node.data);
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.localName;
    if (gone(node)) return '';
    if (tag === 'style' && node.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      if (node.sheet?.disabled) return '';
      const text = node.sheet && (dirtySheets.has(node.sheet) || (!node.textContent.trim() && node.sheet.cssRules.length)) ? rulesOf(node.sheet) : node.textContent;
      return `<style${await attributes(node)}>${(text ?? '').replace(/<\/style/gi, '<\\/style')}</style>`;
    }
    if (tag === 'link' && node.sheet) {
      if (node.sheet.disabled) return '';
      const text = dirtySheets.has(node.sheet) ? rulesOf(node.sheet) : null;
      if (text !== null) return `<style data-from="${escAttr(node.href)}"${node.media ? ` media="${escAttr(node.media)}"` : ''}>${text}</style>`;
    }
    let out = `<${tag}${await attributes(node)}>`;
    if (VOID.has(tag)) return out;
    if (node.shadowRoot) {
      const root = node.shadowRoot;
      out += `<template shadowrootmode="open"${root.delegatesFocus ? ' shadowrootdelegatesfocus' : ''}>${adopted(root)}${await children(root)}</template>`;
    }
    if (tag === 'textarea') out += '\n' + escText(node.value);
    else if (tag === 'template') out += node.innerHTML;
    else if (tag !== 'iframe') {
      if ((tag === 'pre' || tag === 'listing') && node.textContent.startsWith('\n')) out += '\n';
      out += await children(node);
    }
    return `${out}</${tag}>`;
  }
  const adopted = (root) => root.adoptedStyleSheets.map((s) => `<style data-adopted${s.media.mediaText ? ` media="${escAttr(s.media.mediaText)}"` : ''}>${rulesOf(s) ?? ''}</style>`).join('');

  const html = document.documentElement;
  const open = async (el) => `<${el.localName}${await attributes(el)}>`;
  const head = await children(document.head) + adopted(document);
  spaces = '';
  const body = document.body ? await open(document.body) + await children(document.body) + `</${document.body.localName}>` : '<body></body>';
  return {
    doctype: document.compatMode === 'BackCompat' ? '' : '<!DOCTYPE html>',
    html: `${await open(html)}<head>${head}</head>${body}</html>`,
    base: document.baseURI, title: document.title, spaces, stills, reels, warnings: [...new Set(warnings)],
  };
})()
