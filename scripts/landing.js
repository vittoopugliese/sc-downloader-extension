(() => {
  "use strict";

  if (document.documentElement.dataset.view === "goodbye") return;

  const { t, apply } = window.PTLandingI18n;
  apply();
  document.title = t("doc_title");

  // Deterministic noise so the illustrations look the same on every load.
  function noise(seed) {
    let state = seed;
    return () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    };
  }

  // Each stem gets an envelope that reads like its instrument.
  const shapes = {
    original: (x, r) => 0.45 + 0.4 * Math.abs(Math.sin(x * 31)) * r() + 0.1,
    vocals: (x, r) => (Math.sin(x * 9) > -0.2 ? 0.35 + 0.55 * Math.abs(Math.sin(x * 23)) * r() : 0.04),
    drums: (x, r) => (Math.round(x * 64) % 4 === 0 ? 0.75 + 0.25 * r() : 0.12 + 0.2 * r()),
    bass: (x, r) => 0.42 + 0.18 * Math.sin(x * 6) + 0.08 * r(),
    other: (x, r) => 0.22 + 0.3 * Math.abs(Math.sin(x * 3.4)) + 0.12 * r(),
  };

  function fillBars(container, count, shape, seed) {
    const random = noise(seed);
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < count; index += 1) {
      const bar = document.createElement("i");
      bar.style.height = `${Math.max(4, Math.min(100, shape(index / count, random) * 100))}%`;
      fragment.append(bar);
    }
    container.append(fragment);
  }

  const barCount = innerWidth < 600 ? 56 : 110;
  document.querySelectorAll(".daw-row").forEach((row, index) => {
    fillBars(row.querySelector(".bars"), barCount, shapes[row.dataset.stem], 11 + index * 97);
  });

  // The docked panel's waveform uses the frequency colors of the real one.
  const mini = document.getElementById("mini-wave");
  if (mini) {
    const colors = ["#f0a050", "#ff7b38", "#d9b38c", "#ff5500", "#b98a6a"];
    fillBars(mini, 48, (x, r) => 0.25 + 0.65 * Math.abs(Math.sin(x * 17)) * r() + 0.1, 5);
    [...mini.children].forEach((bar, index) => { bar.style.setProperty("--c", colors[index % colors.length]); });
  }

  // Likes search filters the sample list, so the widget answers what the copy promises.
  const likesSearch = document.getElementById("likes-search");
  const likes = [...document.querySelectorAll("#likes-list li")];
  likesSearch.addEventListener("input", () => {
    const query = likesSearch.value.trim().toLowerCase();
    likes.forEach((item) => { item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query); });
  });
})();
