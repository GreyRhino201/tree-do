// Apply the saved appearance before the first paint, including on offline launches.
(() => {
  const palettes = [
    // Name, light background and accent, dark background and accent.
    ["Forest", "#eaf0e8", "#23523f", "#10241d", "#8ddbb2"],
    ["Teal", "#e0f3f2", "#006463", "#08282b", "#69dbd7"],
    ["Blue", "#e5f0ff", "#2055a0", "#101f39", "#8dbfff"],
    ["Violet", "#eee9fc", "#614399", "#241a39", "#c5a6ff"],
    ["Pink", "#fce8f1", "#973660", "#361829", "#ffa5cd"],
    ["Red", "#fbe6e5", "#9d2c37", "#391619", "#ff9996"],
    ["Amber", "#fcf0d7", "#85450b", "#302013", "#ffc170"],
    ["Slate", "#eceff2", "#394859", "#171c24", "#c0cfdf"]
  ];
  const key = "tree-do-theme";
  let choice;
  try { choice = localStorage.getItem(key); } catch {}
  const root = document.documentElement;
  const wideKey = "tree-do-wide-view";
  try { root.classList.toggle("wide-view", localStorage.getItem(wideKey) === "on"); } catch {}
  const options = [];
  for (const mode of ["Light", "Dark"]) {
    for (const [name, light, ink, dark, highlight] of palettes) {
      const night = mode === "Dark";
      options.push({ name, mode, id: mode + " " + name, background: night ? dark : light,
        accent: night ? highlight : ink });
    }
  }

  function apply(option) {
    root.dataset.mode = option.mode.toLowerCase();
    root.style.setProperty("--page", option.background);
    root.style.setProperty("--accent", option.accent);
    document.querySelector('meta[name="theme-color"]').content = option.background;
  }
  let selected = options.find(option => option.id === choice) || options[0];
  apply(selected);

  document.addEventListener("DOMContentLoaded", () => {
    const wide = document.getElementById("wide-view");
    wide.checked = root.classList.contains("wide-view");
    wide.onchange = () => {
      root.classList.toggle("wide-view", wide.checked);
      try { localStorage.setItem(wideKey, wide.checked ? "on" : "off"); } catch {}
    };

    const current = document.getElementById("theme-name");
    function refresh() {
      current.textContent = selected.id;
      for (const button of document.querySelectorAll(".palette button")) {
        button.setAttribute("aria-pressed", String(button.value === selected.id));
      }
    }
    for (const option of options) {
      const button = document.createElement("button");
      button.type = "button";
      button.title = button.value = option.id;
      button.setAttribute("aria-label", option.id);
      button.style.setProperty("--sample", option.background);
      button.style.setProperty("--ink", option.accent);
      button.onclick = () => {
        selected = option;
        apply(option);
        refresh();
        try { localStorage.setItem(key, option.id); } catch {}
      };
      document.getElementById("palette-" + option.mode.toLowerCase()).append(button);
    }
    refresh();
  });
})();
