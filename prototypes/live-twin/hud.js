// hud.js — the instrument panel. Draws each signal as a bar.
//
// Public surface:
//   HUD.update(signals) -> call per frame; pass null to dim the panel
//
// Reading it: each bar measures progress toward that signal's threshold.
// Empty = your calibrated baseline. The tick mark = the threshold.
// A bar that reaches the tick lights up = that signal is firing.
// Bars are clamped at 1.5x so extreme values don't blow out the layout.

const HUD = (() => {
  const root = document.getElementById("hud");
  const MAX_SHOWN = 1.5; // bars clamp here; tick sits at 1.0 / 1.5

  let fills = null; // signal name -> fill element

  function build(names) {
    fills = {};
    for (const name of names) {
      const row = document.createElement("div");
      row.className = "hud-row";
      row.innerHTML = `
        <span class="hud-label">${name.replaceAll("_", " ")}</span>
        <div class="hud-track">
          <div class="hud-fill"></div>
          <div class="hud-tick"></div>
        </div>
      `;
      root.appendChild(row);
      fills[name] = row.querySelector(".hud-fill");
    }
  }

  function update(signals) {
    if (!signals) {
      root.classList.add("dim");
      return;
    }
    root.classList.remove("dim");

    if (!fills) build(Object.keys(signals));

    for (const [name, value] of Object.entries(signals)) {
      const fill = fills[name];
      if (!fill) continue;
      const clamped = Math.max(0, Math.min(value, MAX_SHOWN));
      fill.style.width = `${(clamped / MAX_SHOWN) * 100}%`;
      fill.classList.toggle("hot", value >= 1);
    }
  }

  return { update };
})();
