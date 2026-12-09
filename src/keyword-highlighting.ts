import { emptyKeywordSet, type KeywordRule, type KeywordSet } from "./highlight";
import { keys, readStored } from "./workspace";

/** Keyword sets shared by every open terminal. */
class KeywordStore {
  private loaded: KeywordSet[] | null = null;

  get sets(): KeywordSet[] {
    if (!this.loaded) {
      const stored = readStored<KeywordSet[]>(keys.keywords, []);
      this.loaded = Array.isArray(stored)
        ? stored.filter((set) => set && typeof set.name === "string" && Array.isArray(set.rules))
        : [];
    }
    return this.loaded;
  }

  save() {
    localStorage.setItem(keys.keywords, JSON.stringify(this.sets));
  }

  rules(): KeywordRule[] {
    return this.sets.filter((set) => set.enabled).flatMap((set) => set.rules);
  }

  replace(sets: KeywordSet[]) {
    this.loaded = sets;
    this.save();
  }
}

export const keywords = new KeywordStore();

const palette = ["#ffcc00", "#ff6b6b", "#6be6b7", "#88b7f3", "#c6a8ee", "#83d4e4"];

export function formatRules(rules: KeywordRule[]): string {
  return rules
    .map((rule) => [rule.pattern, rule.color, rule.bold ? "bold" : "", rule.caseSensitive ? "case" : ""]
      .filter(Boolean).join(" | "))
    .join("\n");
}

export function parseRules(text: string): { rules: KeywordRule[]; error: string | null } {
  const rules: KeywordRule[] = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [patternRaw, colorRaw, ...flags] = line.split("|").map((part) => part.trim());
    if (!patternRaw) {
      return { rules, error: `Line ${index + 1} needs a keyword.` };
    }
    if (patternRaw.length > 200) {
      return { rules, error: `Line ${index + 1} is longer than 200 characters.` };
    }
    const color = colorRaw && /^#[0-9a-f]{6}$/i.test(colorRaw) ? colorRaw : palette[index % palette.length];
    const lowered = flags.map((flag) => flag.toLowerCase());
    rules.push({
      pattern: patternRaw,
      color,
      bold: lowered.includes("bold"),
      caseSensitive: lowered.includes("case"),
    });
    if (rules.length >= 200) {
      return { rules, error: "Use at most 200 keywords per set." };
    }
  }
  return { rules, error: null };
}

export function bindKeywordEditor() {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const dialog = get<HTMLDialogElement>("keywords-dialog");
  const list = get("keyword-sets");
  const form = get<HTMLFormElement>("keyword-form");
  const name = get<HTMLInputElement>("keyword-name");
  const rulesText = get<HTMLTextAreaElement>("keyword-rules");
  const enabled = get<HTMLInputElement>("keyword-enabled");
  const error = get("keyword-error");
  const reset = get<HTMLButtonElement>("keyword-reset");
  let editing: string | null = null;

  function showError(text = "") {
    error.textContent = text;
    error.hidden = !text;
  }

  function render() {
    list.replaceChildren();
    if (!keywords.sets.length) {
      const empty = document.createElement("p");
      empty.className = "library-message";
      empty.textContent = "No keyword sets yet. Add one below.";
      list.append(empty);
    }
    for (const set of keywords.sets) {
      const row = document.createElement("section");
      row.className = "keyword-set";
      const title = document.createElement("label");
      const toggle = document.createElement("input");
      toggle.type = "checkbox";
      toggle.checked = set.enabled;
      toggle.setAttribute("aria-label", `Enable ${set.name}`);
      toggle.addEventListener("change", () => {
        set.enabled = toggle.checked;
        keywords.save();
      });
      const strong = document.createElement("strong");
      strong.textContent = set.name;
      const count = document.createElement("small");
      count.textContent = `${set.rules.length} ${set.rules.length === 1 ? "keyword" : "keywords"}`;
      title.append(toggle, strong, count);
      const actions = document.createElement("div");
      actions.className = "inline-controls";
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "button small secondary";
      edit.textContent = "Edit";
      edit.addEventListener("click", () => load(set));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button small secondary";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => {
        keywords.replace(keywords.sets.filter((entry) => entry.id !== set.id));
        if (editing === set.id) clear();
        render();
      });
      actions.append(edit, remove);
      row.append(title, actions);
      list.append(row);
    }
  }

  function clear() {
    editing = null;
    form.reset();
    enabled.checked = true;
    rulesText.value = "";
    name.value = "";
    showError();
    get("keyword-editor-title").textContent = "Add keyword set";
  }

  function load(set: KeywordSet) {
    editing = set.id;
    name.value = set.name;
    enabled.checked = set.enabled;
    rulesText.value = formatRules(set.rules);
    get("keyword-editor-title").textContent = `Edit ${set.name}`;
    showError();
    name.focus();
  }

  get("keywords-tool").addEventListener("click", () => {
    clear();
    render();
    dialog.showModal();
  });
  reset.addEventListener("click", clear);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const parsed = parseRules(rulesText.value);
    if (parsed.error) {
      showError(parsed.error);
      return;
    }
    const label = name.value.trim();
    if (!label || label.length > 60) {
      showError("Enter a keyword set name of up to 60 characters.");
      return;
    }
    const set: KeywordSet = editing
      ? { id: editing, name: label, enabled: enabled.checked, rules: parsed.rules }
      : { ...emptyKeywordSet(label), enabled: enabled.checked, rules: parsed.rules };
    if (keywords.sets.some((entry) => entry.name === label && entry.id !== set.id)) {
      showError("A keyword set with that name already exists.");
      return;
    }
    keywords.replace(editing
      ? keywords.sets.map((entry) => entry.id === editing ? set : entry)
      : [...keywords.sets, set]);
    clear();
    render();
  });
}
