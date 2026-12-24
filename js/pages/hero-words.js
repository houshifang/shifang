// 三个词保持原始字形，句点随词尾平移。
window.initHeroWords = (track) => {
  const toggle = track.parentElement.querySelector(".title-toggle");
  const dot = track.parentElement.querySelector(".dot");
  const name = track.firstElementChild;
  const labels = [name.textContent.replace(/\s/g, ""), ...track.dataset.roles.trim().split(/\s+/)];
  const splitAtI = labels.every(text => /^.+I.+$/.test(text));

  function run(text) {
    const group = document.createElement("span");
    group.className = "title-run";
    for (const [index, char] of [...text].entries()) {
      const glyph = document.createElement("span");
      glyph.className = "title-letter";
      if (char === "A" && text[index - 1] === "F") glyph.classList.add("title-letter--fa");
      glyph.textContent = char;
      group.append(glyph);
    }
    return group;
  }

  // SH | I | FANG, DES | I | GN | ER, BU | I | LD | ER.
  // 共用的笔画直接滑到下一组位置。文案换成没有 I 的词时，整行逐字翻换。
  function makeWord(text) {
    const word = document.createElement("span");
    word.className = "title-word";
    if (!splitAtI) {
      const line = run(text);
      word.append(line);
      return { word, line };
    }
    const index = text.indexOf("I");
    const after = text.slice(index + 1);
    const prefix = run(text.slice(0, index));
    const stem = run("I");
    const suffix = run("");
    const ending = after.length > 2 && after.endsWith("ER") ? run("ER") : null;
    const body = run(ending ? after.slice(0, -2) : after);
    suffix.append(body);
    if (ending) suffix.append(ending);
    word.append(prefix, stem, suffix);
    return { word, prefix, stem, suffix, body, ending };
  }

  // I 左边的字组对齐右边缘，右边的字组对齐左边缘，只移动，不拉伸。
  const slide = { duration: 0.8, ease: "power3.inOut" };

  function addTurn(tl, from, to, at) {
    const keepEnding = from.ending && to.ending;
    const parts = splitAtI ? ["prefix", "stem", "suffix"] : ["line"];
    if (keepEnding) parts.splice(2, 1, "body", "ending");
    const leaving = [];
    const entering = [];
    const shared = [];
    const reset = [];

    const endAt = at + (to.dotX < from.dotX ? 0.14 : 0);
    tl.set(to.word, { visibility: "visible" }, at)
      .to(dot, { xPercent: to.dotX, ...slide }, endAt);
    for (const key of parts) {
      const a = from[key];
      const b = to[key];
      const start = a.getBoundingClientRect();
      const end = b.getBoundingClientRect();
      const edge = key === "prefix" ? "right" : "left";
      const distance = end[edge] - start[edge];
      tl.set(b, { xPercent: -distance / end.width * 100 }, at)
        .to(b, { xPercent: 0, ...slide }, key === "ending" ? endAt : at);
      if (key === "stem" || key === "ending") {
        shared.push(a);
      } else {
        tl.to(a, { xPercent: distance / start.width * 100, ...slide }, at);
        reset.push(a);
        leaving.push(...a.querySelectorAll(".title-letter"));
        entering.push(...b.querySelectorAll(".title-letter"));
      }
    }

    const roll = { duration: 0.72, ease: "power2.inOut", stagger: { amount: 0.28 } };
    if (shared.length) tl.set(shared, { opacity: 0 }, at);
    tl.set(entering, { yPercent: 75, rotationX: 58 }, at)
      .to(leaving, { yPercent: -75, rotationX: -58, ...roll }, at)
      .to(entering, { yPercent: 0, rotationX: 0, ...roll }, at)
      .set(from.word, { visibility: "hidden" })
      .set(reset, { xPercent: 0 })
      .set(leaving, { yPercent: 0, rotationX: 0 });
    if (shared.length) tl.set(shared, { opacity: 1 });
  }

  gsap.matchMedia().add("(prefers-reduced-motion: no-preference)", () => {
    const rows = labels.map(makeWord);
    track.replaceChildren(...rows.map(row => row.word));
    const right = track.getBoundingClientRect().right;
    const dotWidth = dot.getBoundingClientRect().width;
    for (const row of rows) {
      row.dotX = (row.word.getBoundingClientRect().right - right) / dotWidth * 100;
    }
    gsap.set(dot, { xPercent: rows[0].dotX });

    const loop = gsap.timeline({ repeat: -1, paused: true });
    const stops = [];
    rows.forEach((row, i) => {
      const at = loop.duration() + (i === 0 ? 3.2 : 2.2);
      addTurn(loop, row, rows[(i + 1) % rows.length], at);
      stops.push({ at, end: loop.duration() });
    });

    let paused = false;
    let onScreen = true;
    const sync = () => loop.paused(paused || !onScreen || document.hidden);
    const toggleRotation = () => {
      paused = !paused;
      if (paused) {
        const turn = stops.find(({ at, end }) => loop.time() >= at && loop.time() < end);
        if (turn) loop.time(turn.end);
      }
      toggle.setAttribute("aria-label", paused ? "继续标题轮换" : "暂停标题轮换");
      sync();
    };
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      sync();
    });
    observer.observe(track);
    toggle.hidden = false;
    toggle.addEventListener("click", toggleRotation);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      observer.disconnect();
      toggle.hidden = true;
      toggle.setAttribute("aria-label", "暂停标题轮换");
      toggle.removeEventListener("click", toggleRotation);
      document.removeEventListener("visibilitychange", sync);
      track.replaceChildren(name);
    };
  });
};
