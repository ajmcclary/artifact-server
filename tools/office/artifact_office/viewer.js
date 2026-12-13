const byId = id => document.getElementById(id);
const body = document.body;
const main = document.querySelector("main");
const sections = [...main.querySelectorAll("section")];
const buttons = [...document.querySelectorAll("nav button")];
const sheet = body.classList.contains("spreadsheet");
const hasPrint = Boolean(byId("edition"));
const fit = byId("fit");
const range = byId("range");
const part = byId("part");
const pill = byId("pill");
if (window.parent !== window) body.classList.add("embedded");
let current = sections.find(node => node.dataset.reviewPart === body.dataset.default);
let edition = hasPrint ? "print" : "text";
let zoom = 100;
let selected = "";
let origin;
let end;
let hit;
let lastSearch = "";
let match = -1;
let ready = false;
const send = message => {
  if (window.parent !== window) window.parent.postMessage(message, "*");
};
const partId = () => current.dataset.reviewPart;
const state = () => ({
  direction: "ltr", locale: "en", pageVersion: 1, scenarioId: partId(), theme: "light",
  viewport: {height: window.innerHeight, width: window.innerWidth},
  props: selected ? {partId: partId(), edition, zoom, range: selected} : {partId: partId(), edition, zoom}
});
const changed = () => {
  if (ready) send({type: "as-page-state", requestId: null, state: state()});
};
const notice = value => {
  byId("notice").hidden = !value;
  byId("notice").textContent = value;
};
const panel = open => {
  byId("panel").hidden = !open;
  byId("options").setAttribute("aria-expanded", String(open));
  if (open) byId("query").focus();
};
const rail = open => {
  body.classList.toggle("rail", open);
  byId("rail").setAttribute("aria-pressed", String(open));
};
function resize(amount) {
  if (Number.isFinite(amount)) {
    fit.value = "custom";
    zoom = Math.min(400, Math.max(10, amount));
  } else if (fit.value !== "custom") {
    current.style.zoom = "1";
    const width = (main.clientWidth - (sheet ? 0 : 32)) / current.offsetWidth;
    const height = (main.clientHeight - (sheet ? 60 : 110)) / current.offsetHeight;
    const reflow = !sheet && edition === "text" && window.innerWidth <= 720;
    const scale = fit.value === "width" || reflow ? width : Math.min(width, height);
    zoom = Math.min(400, Math.max(10, Math.floor(100 * scale)));
  }
  current.style.zoom = String(zoom / 100);
  current.dataset.reviewZoom = String(zoom);
  byId("zoom").textContent = zoom + "%";
}
function sorter(on) {
  body.classList.toggle("sorting", on);
  byId("sort")?.setAttribute("aria-pressed", String(on));
}
function show(target, props = {}) {
  notice("");
  panel(false);
  sorter(false);
  current = target;
  const index = sections.indexOf(target);
  for (const section of sections) section.hidden = section !== current;
  buttons.forEach((button, i) => button.setAttribute("aria-current", String(i === index)));
  if (body.classList.contains("rail")) buttons[index].scrollIntoView({block: "nearest", inline: "nearest"});
  if (part) part.value = target.dataset.reviewPart;
  if (hasPrint) {
    edition = props.edition ?? edition;
    current.querySelector(".text").hidden = edition === "print";
    current.querySelector(".print").hidden = edition !== "print";
    byId("edition").setAttribute("aria-pressed", String(edition === "text"));
  }
  byId("prev").disabled = index === 0;
  byId("next").disabled = index + 1 === sections.length;
  byId("position").textContent = body.dataset.unit + " " + (index + 1) + " of " + sections.length;
  main.scrollTo(0, 0);
  resize(props.zoom);
  if (sheet) select(...addresses(target, props.range ?? "A1"));
}
function go(index) {
  if (!sections[index]) return;
  show(sections[index]);
  changed();
}
function step(delta) {
  go(sections.indexOf(current) + delta);
}
function addresses(section, ref) {
  if (!sheet || String(ref) !== ref || !/^[A-Z]{1,3}[1-9]\d{0,3}(:[A-Z]{1,3}[1-9]\d{0,3})?$/u.test(ref)) return null;
  const cells = ref.split(":").map(key => section.querySelector('[data-cell="' + key + '"]'));
  return cells.every(Boolean) ? cells : null;
}
function select(first, last = first) {
  origin = first;
  end = last;
  const table = first.closest("table");
  const [top, bottom] = [first.parentNode.rowIndex, last.parentNode.rowIndex].toSorted((a,b) => a-b);
  const [left, right] = [first.cellIndex, last.cellIndex].toSorted((a,b) => a-b);
  const start = table.rows[top].cells[left];
  const finish = table.rows[bottom].cells[right];
  selected = start.dataset.cell + (start === finish ? "" : ":" + finish.dataset.cell);
  for (const old of main.querySelectorAll("[data-review-range]")) {
    delete old.dataset.reviewRange;
    old.tabIndex = -1;
  }
  for (let row = top; row <= bottom; row++) {
    for (let col = left; col <= right; col++) table.rows[row].cells[col].dataset.reviewRange = selected;
  }
  last.tabIndex = 0;
  range.value = selected;
  const formula = start.dataset.formula;
  byId("value").value = formula ? "=" + formula : start.textContent;
  last.scrollIntoView({block: "nearest", inline: "nearest"});
  notice("");
}
function enterRange() {
  const cells = addresses(current, range.value.trim().toUpperCase());
  if (!cells) {
    notice("Location unavailable. Enter a cell or a range in this sheet.");
    return;
  }
  select(...cells);
  end.focus();
  changed();
}
function search() {
  const query = byId("query").value.trim().toLowerCase();
  hit?.classList.remove("hit");
  if (!query) {
    byId("count").textContent = "";
    return;
  }
  const results = [...main.querySelectorAll(".text :is(p,h1,h2,h3,h4,h5,h6,td:not(:has(p)))")]
    .filter(node => node.textContent.toLowerCase().includes(query));
  match = query === lastSearch && results.length ? (match + 1) % results.length : 0;
  lastSearch = query;
  byId("count").textContent = results.length ? (match + 1) + "/" + results.length : "No matches";
  hit = results[match];
  if (!hit) return;
  show(hit.closest("section"), {edition: "text"});
  if (sheet) select(hit);
  hit.classList.add("hit");
  hit.scrollIntoView({block: "center", inline: "nearest"});
  changed();
}
function present(value) {
  body.classList.toggle("presenting", value);
  fit.value = "page";
  show(current, {edition: hasPrint ? "print" : "text"});
  main.focus();
  changed();
}
function toggle(button, name, inverted = false) {
  byId(button).addEventListener("click", () => {
    const on = body.classList.toggle(name);
    byId(button).setAttribute("aria-pressed", String(inverted ? !on : on));
    resize();
  });
}
if (sheet) {
  fit.value = "custom";
  toggle("formulabar", "no-formula", true);
  toggle("grid", "no-grid", true);
  part.addEventListener("change", () => go(sections.findIndex(node => node.dataset.reviewPart === part.value)));
  toggle("compact", "compact");
  range.addEventListener("keydown", event => {
    if (event.key === "Enter") enterRange();
  });
  main.addEventListener("click", event => {
    const cell = event.target.closest("td");
    if (!cell) return;
    select(event.shiftKey ? origin : cell, cell);
    cell.focus();
    changed();
  });
  main.addEventListener("keydown", event => {
    if (!event.target.matches("td") || !event.key.startsWith("Arrow")) return;
    const row = end.parentNode.rowIndex + Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
    const col = end.cellIndex + Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
    const cell = end.closest("table").rows[row]?.cells[col];
    event.preventDefault();
    if (!cell?.dataset.cell) return;
    select(event.shiftKey ? origin : cell, cell);
    cell.focus();
    changed();
  });
}
buttons.forEach((button, i) => button.addEventListener("click", () => {
  go(i);
  if (window.innerWidth <= 720) rail(false);
}));
byId("rail").addEventListener("click", () => {rail(!body.classList.contains("rail")); resize()});
let quiet = 0;
main.addEventListener("scroll", () => {
  pill.dataset.quiet = "true";
  clearTimeout(quiet);
  quiet = setTimeout(() => {delete pill.dataset.quiet}, 900);
}, {passive: true});
document.addEventListener("pointerdown", event => {
  if (!byId("panel").hidden && !event.target.closest("#panel, #options")) panel(false);
});
byId("options").addEventListener("click", () => panel(byId("panel").hidden));
byId("close").addEventListener("click", () => {panel(false); byId("options").focus()});
byId("prev").addEventListener("click", () => step(-1));
byId("next").addEventListener("click", () => step(1));
byId("more").addEventListener("click", () => {resize(zoom + 10); changed()});
byId("less").addEventListener("click", () => {resize(zoom - 10); changed()});
byId("zoom").addEventListener("click", () => {resize(100); changed()});
fit.addEventListener("change", () => {resize(); changed()});
byId("find").addEventListener("click", search);
byId("query").addEventListener("keydown", event => {if (event.key === "Enter") search()});
byId("query").addEventListener("input", () => {lastSearch = ""; hit?.classList.remove("hit"); byId("count").textContent = ""});
byId("edition")?.addEventListener("click", () => {
  show(current, {edition: edition === "text" ? "print" : "text"});
  changed();
});
byId("sort")?.addEventListener("click", () => {
  panel(false);
  sorter(!body.classList.contains("sorting"));
  buttons[sections.indexOf(current)].focus();
});
byId("present")?.addEventListener("click", () => {panel(false); present(true)});
byId("exit").addEventListener("click", () => present(false));
window.addEventListener("resize", () => resize());
window.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    if (!byId("panel").hidden) {
      panel(false);
      byId("options").focus();
      return;
    }
    sorter(false);
    if (body.classList.contains("presenting")) present(false);
    return;
  }
  if (event.target.closest("input,select,td") || event.metaKey || event.altKey || event.ctrlKey) return;
  if (event.key === "ArrowRight" || event.key === "ArrowLeft") step(event.key === "ArrowRight" ? 1 : -1);
});
for (const image of main.querySelectorAll("img")) {
  image.addEventListener("load", () => {if (image.closest("section") === current) resize()});
  image.addEventListener("error", () => {
    if (image.closest("section") === current) {
      show(current, {edition: "text"});
      notice("Print image unavailable. Showing text.");
      changed();
    }
  });
}
const regions = new Map();
for (const node of main.querySelectorAll("[data-review-region]")) {
  const id = node.dataset.reviewRegion;
  regions.set(id, regions.has(id) ? null : node);
}
function visibleRegion(id) {
  const node = regions.get(id);
  return node && !node.closest("[hidden]") ? node : null;
}
function regionAt(selector) {
  if (String(selector) !== selector || selector.length > 1024) return null;
  try {
    const matches = document.querySelectorAll(selector);
    if (matches.length !== 1) return null;
    const node = matches[0].closest("[data-review-region]");
    if (!node || !visibleRegion(node.dataset.reviewRegion)) return null;
    return {
      regionId: node.dataset.reviewRegion, tagName: node.localName,
      label: (node.dataset.cell ?? node.getAttribute("aria-label") ?? node.textContent).slice(0, 128)
    };
  } catch {
    return null;
  }
}
function restore(props) {
  const targets = sections.filter(node => node.dataset.reviewPart === props?.partId);
  if (targets.length !== 1) return false;
  const target = targets[0];
  if (!target || Object.keys(props).some(key => !["partId", "zoom", "range", "edition"].includes(key))) return false;
  if (Object.hasOwn(props, "range") && !addresses(target, props.range)) return false;
  if (Object.hasOwn(props, "zoom") && (!Number.isFinite(props.zoom) || props.zoom < 10 || props.zoom > 400)) return false;
  if (Object.hasOwn(props, "edition") && props.edition !== "text" && !(hasPrint && props.edition === "print")) return false;
  show(target, props);
  return true;
}
window.addEventListener("message", event => {
  const message = event.data;
  if (event.source !== window.parent || window.parent === window || !message) return;
  if (message.type === "as-page-welcome" && message.pageVersion === 1) {
    send({type: "as-page-hello", capabilities: ["capture", "restore", "regions"], pageVersion: 1});
    return;
  }
  const {requestId} = message;
  if (!requestId || String(requestId) !== requestId || requestId.length > 64) return;
  switch (message.type) {
    case "as-page-restore": {
      const ok = restore(message.props);
      if (!ok) notice("Location unavailable");
      const reply = {type: "as-page-restored", requestId, state: state(), ok};
      send(ok ? reply : {...reply, reason: "adapter-error"});
      break;
    }
    case "as-page-capture":
      send({type: "as-page-state", requestId, state: state()});
      break;
    case "as-page-region-at":
      send({type: "as-page-region", requestId, region: regionAt(message.selector)});
      break;
    case "as-page-region-find": {
      if (!Array.isArray(message.regionIds)) break;
      const results = message.regionIds.slice(0,64).filter(id => regions.has(id)).map(regionId => {
        const region = visibleRegion(regionId);
        const count = regions.get(regionId) === null ? 2 : Number(region !== null);
        return {regionId, count, tagName: region?.localName ?? null};
      });
      send({type: "as-page-regions", requestId, results});
      break;
    }
  }
});
body.classList.add("ready");
show(current);
ready = true;
send({type: "as-page-hello", capabilities: ["capture", "restore", "regions"], pageVersion: 1});
