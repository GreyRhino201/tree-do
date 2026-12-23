// Read scheduling phrases at the end of the name. Never rewrite the text being typed.
function parseQuickEntry(value, categories, people, now = new Date(), chore = false) {
  const weekdays = [
    ["sunday","sun","zondag","zo"], ["monday","mon","maandag","ma"],
    ["tuesday","tue","tues","dinsdag","di"], ["wednesday","wed","woensdag","wo"],
    ["thursday","thu","thurs","donderdag"], ["friday","fri","vrijdag","vr"],
    ["saturday","sat","zaterdag","za"]
  ];
  const priorityNames = new Map([
    ["low","Low"], ["laag","Low"], ["medium","Medium"], ["gemiddeld","Medium"],
    ["high","High"], ["hoog","High"], ["urgent","Urgent"], ["dringend","Urgent"]
  ]);
  let title = value.trim();
  const result = {};
  const offset = days => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    return dayKey(date);
  };
  function consume(match) {
    title = title.slice(0, match.index).trimEnd();
  }
  function consumeDeadline(match) {
    consume(match);
    title = title.replace(/\s+(?:due\s+by|by|uiterlijk)$/i, "").trimEnd();
  }
  // Match whole, unique tags only. Never guess when two people share an initial.
  function tag(prefix, entries, field, key) {
    const matches = entries.filter(entry => {
      const suffix = prefix + entry[field].trim();
      const start = title.length - suffix.length;
      return start > 0 && /\s/.test(title[start - 1]) &&
        title.slice(start).toLowerCase() === suffix.toLowerCase();
    });
    if (matches.length !== 1) return false;
    result[key] = matches[0].id;
    title = title.slice(0, -matches[0][field].trim().length - 1).trimEnd();
    return true;
  }
  while (title) {
    if (!result.categoryId && tag("#", categories, "name", "categoryId")) continue;
    if (!result.assignee && tag("@", people, "letter", "assignee")) continue;
    const word = title.match(/(?:^|\s)([a-z]+)$/i);
    const last = word?.[1].toLowerCase();
    if (!result.priority && priorityNames.has(last)) {
      result.priority = priorityNames.get(last);
      consume(word);
      continue;
    }
    const time = title.match(/(?:^|\s)(?:(at|om|by)\s+)?(\d{1,2})(?::([0-5]\d))?\s*(am|pm|uur)?$/i);
    if (!result.remind && time && (time[1] || time[3] || time[4])) {
      let hour = Number(time[2]);
      const suffix = time[4]?.toLowerCase();
      if (suffix === "am" || suffix === "pm") {
        if (hour < 1 || hour > 12) break;
        hour = hour % 12 + (suffix === "pm" ? 12 : 0);
      }
      if (hour > 23) break;
      result.remind = String(hour).padStart(2, "0") + ":" + (time[3] || "00");
      consume(time);
      continue;
    }
    const interval = title.match(/(?:^|\s)(?:every|elke|elk|iedere|ieder)\s+(?:(\d{1,3})\s+)?(days?|dag|dagen|weeks?|weken|months?|maand|maanden|years?|jaar|jaren)$/i);
    const frequency = { daily: "day", dagelijks: "day", weekly: "week", wekelijks: "week",
      monthly: "month", maandelijks: "month", yearly: "year", jaarlijks: "year" };
    if (!result.repeat && (interval || Object.hasOwn(frequency, last))) {
      if (chore && (frequency[last]==="year" || /^(year|ja)/i.test(interval?.[2]))) break;
      result.every = Number(interval?.[1] || 1);
      if (result.every < 1 || result.every > 365) { delete result.every; break; }
      result.repeat = interval ? ({ d:"day", w:"week", m:"month", y:"year", j:"year" })[interval[2][0].toLowerCase()] : frequency[last];
      consume(interval || word);
      continue;
    }
    if (result.dueBy) break;
    const weekday = weekdays.findIndex(names => names.includes(last));
    if (weekday >= 0) {
      const prefix = title.slice(0, word.index).match(/(?:^|\s)(every|elke|iedere|on|op|next|volgende)$/i);
      const repeating = prefix && /^(every|elke|iedere)$/i.test(prefix[1]);
      if (repeating && result.repeat) break;
      if (repeating) {
        Object.assign(result, { repeat: chore ? "weekdays" : "week", every: 1 });
        if (chore) result.weekday = weekday || 7;
      }
      const distance = (weekday - now.getDay() + 7) % 7;
      result.dueBy = offset(distance || (/^(next|volgende)$/i.test(prefix?.[1]) ? 7 : 0));
      consumeDeadline(prefix || word);
      continue;
    }
    const relative = title.match(/(?:^|\s)(day after tomorrow|overmorgen|tomorrow|tmr|morgen|today|vandaag)$/i);
    if (relative) {
      result.dueBy = offset(/^(today|vandaag)$/i.test(relative[1]) ? 0 : /^(overmorgen|day after tomorrow)$/i.test(relative[1]) ? 2 : 1);
      consumeDeadline(relative);
      continue;
    }
    const iso = title.match(/(?:^|\s)(\d{4}-\d\d-\d\d)$/);
    if (iso && validDate(iso[1])) {
      result.dueBy = iso[1];
      consumeDeadline(iso);
      continue;
    }
    const ordinal = title.match(/(?:^|\s)(?:(?:on the|the|op de|de)\s+)?([1-9]|[12]\d|3[01])(?:st|nd|rd|th|e|ste|de)$/i);
    if (ordinal) {
      const day = Number(ordinal[1]);
      for (let month = 0; month < 3; month++) {
        const date = new Date(now.getFullYear(), now.getMonth() + month, day, 12);
        if (date.getDate() === day && dayKey(date) >= offset(0)) {
          result.dueBy = dayKey(date);
          break;
        }
      }
      consumeDeadline(ordinal);
      continue;
    }
    break;
  }
  return title ? { title, ...result } : { title: value.trim() };
}

const smartEntry = document.querySelector("#smart-entry");
try { smartEntry.checked = localStorage.getItem("tree-do-smart-entry") !== "off"; } catch {}
smartEntry.onchange = () => {
  try { localStorage.setItem("tree-do-smart-entry", smartEntry.checked ? "on" : "off"); } catch {}
};

function setupQuickEntry({ editor, input, due, priority, category, initial, people, categories }) {
  const toggle = document.querySelector("#task-expand");
  const fields = document.createElement("div");
  fields.className = "entry-fields";
  fields.id = "entry-fields";
  const panel = due.closest(".due-panel");
  fields.append(panel);
  if (category.parentElement) fields.append(category.parentElement);
  const preview = document.createElement("div");
  preview.className = "entry-preview";
  preview.setAttribute("aria-live", "polite");
  const literal = document.createElement("button");
  literal.type = "button";
  literal.className = "quiet-button literal-entry";
  literal.hidden = true;
  editor.append(preview, literal, fields);
  function expand(open) {
    fields.hidden = !open;
    preview.hidden = open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.title = open ? "Hide details" : "Show details";
    toggle.setAttribute("aria-label", toggle.title);
  }
  const chore = editor.classList.contains("chore-editor");
  expand(chore);
  toggle.onclick = () => expand(fields.hidden);
  editor.addEventListener("invalid", event => {
    if (fields.contains(event.target)) expand(true);
  }, true);

  const manual = new Set();
  let literalMode = false;
  let parsed = { title: "" };
  let parsedInput = "";
  const controls = { dueBy: due, priority, categoryId: category, ...due.quickControls };
  function showPreview() {
    const details = due.details();
    const person = people.find(entry => entry.id === details.assignee);
    const labels = [
      due.value && shortDay.format(asDay(due.value)) + (due.value.slice(0,4) === String(new Date().getFullYear()) ? "" : " " + due.value.slice(0,4)),
      details.remind,
      details.scheduleDays ? scheduleLabel(details) : details.repeat && "Every " + (details.every === 1 ? details.repeat : details.every + " " + details.repeat + "s"),
      person && "@" + person.letter,
      Number(category.value) ? "#" + category.selectedOptions[0].text : "",
      priority.value
    ];
    preview.replaceChildren();
    for (const text of labels.filter(Boolean)) {
      const chip = document.createElement("span");
      chip.textContent = text;
      preview.append(chip);
    }
    literal.hidden = !literalMode && parsed.title === input.value.trim();
    literal.textContent = literalMode ? "Use smart entry" : "Keep full title";
  }
  function parse() {
    parsedInput = input.value;
    parsed = smartEntry.checked && !literalMode ? parseQuickEntry(input.value, categories, people, new Date(), chore) : { title: input.value.trim() };
    const defaults = { ...initial, every: 1, repeat: chore ? "day" : "" };
    const repeat = manual.has("repeat") ? controls.repeat.value : parsed.repeat;
    const time = manual.has("remind") ? controls.remind.value : parsed.remind;
    if (!initial.dueBy && (repeat || time)) defaults.dueBy = dayKey(new Date());
    for (const [key, control] of Object.entries(controls)) {
      if (!manual.has(key)) control.value = parsed[key] ?? defaults[key] ?? "";
    }
    if (!manual.has("assignee")) due.setAssignee(parsed.assignee || initial.assignee || "");
    due.refresh(manual.has("repeat") ? undefined : parsed.weekday);
    showPreview();
  }
  function override(event) {
    for (const [key, control] of Object.entries(controls)) {
      if (event.target === control) manual.add(key);
    }
    if (event.target.closest(".schedule-days")) manual.add("repeat");
    if (event.target === controls.repeat) manual.add("every");
    if (event.target === controls.every) manual.add("repeat");
    if (event.target.closest(".member-choices, .assignment-modes")) manual.add("assignee");
    if (event.target.closest(".assignment-modes")) manual.add("repeat");
    if (event.target.matches(".clear-field")) {
      manual.add("remind");
      if (event.target.parentElement.contains(due)) {
        manual.add("dueBy");
        manual.add("repeat");
      }
    }
    showPreview();
  }
  fields.oninput = fields.onchange = override;
  fields.onclick = event => { if (event.target.closest("button")) override(event); };
  literal.onclick = () => { literalMode = !literalMode; parse(); };
  input.oninput = parse;
  if (smartEntry.checked) input.placeholder = "Try “Milk tomorrow at 5pm”";
  showPreview();
  return () => input.value === parsedInput ? parsed.title : input.value.trim();
}

